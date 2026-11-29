const fs = require('fs');
const path = require('path');
const { trace, metrics, logs, SeverityNumber, SpanStatusCode } = require('@opentelemetry/api');
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { resourceFromAttributes } = require('@opentelemetry/resources');
const { ATTR_SERVICE_NAME } = require('@opentelemetry/semantic-conventions');
const { PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics');
const { BatchLogRecordProcessor } = require('@opentelemetry/sdk-logs');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-http');
const { OTLPLogExporter } = require('@opentelemetry/exporter-logs-otlp-http');
const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');

const tracer = trace.getTracer('backend');
const otelLogger = logs.getLogger('backend');

let metricInstruments = null;

function instruments() {
  if (!metricInstruments) {
    const meter = metrics.getMeter('backend');
    metricInstruments = {
      requestDuration: meter.createHistogram('http_server_latency_seconds', {
        description: 'Latencia de las peticiones HTTP por endpoint',
        unit: 's',
        advice: {
          explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10],
        },
      }),
      requestsTotal: meter.createCounter('http_server_requests_total', {
        description: 'Total de peticiones HTTP por endpoint y status code',
      }),
      errorsTotal: meter.createCounter('http_server_errors_total', {
        description: 'Total de respuestas HTTP con status code >= 400',
      }),
    };
  }
  return metricInstruments;
}

function emit(severityNumber, severityText, body, attributes) {
  otelLogger.emit({
    severityNumber,
    severityText,
    body,
    attributes,
    timestamp: Date.now(),
  });
}

const logger = {
  info(body, attributes = {}) {
    emit(SeverityNumber.INFO, 'INFO', body, attributes);
  },
  error(body, attributes = {}, error) {
    const errorAttributes = { ...attributes };
    if (error) {
      errorAttributes['exception.type'] = error.name || 'Error';
      errorAttributes['exception.message'] = error.message || String(error);
      errorAttributes['exception.stacktrace'] = error.stack || '';
    }
    emit(SeverityNumber.ERROR, 'ERROR', body, errorAttributes);
  },
};

function routeName(req) {
  if (!req.route) {
    return 'unmatched';
  }
  return `${req.baseUrl || ''}${req.route.path}`;
}

function httpMetricsMiddleware(req, res, next) {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const durationSeconds = Number(process.hrtime.bigint() - start) / 1e9;
    const route = routeName(req);
    const attributes = {
      'http.request.method': req.method,
      'http.route': route,
      'http.response.status_code': res.statusCode,
    };

    const { requestDuration, requestsTotal, errorsTotal } = instruments();
    requestDuration.record(durationSeconds, attributes);
    requestsTotal.add(1, attributes);
    if (res.statusCode >= 400) {
      errorsTotal.add(1, attributes);
    }

    logger.info('HTTP request completed', {
      operation: `${req.method} ${route}`,
      'http.request.method': req.method,
      'http.route': route,
      'http.response.status_code': res.statusCode,
      'url.path': req.originalUrl,
      duration_ms: Math.round(durationSeconds * 1000),
    });
  });

  next();
}

function withDbSpan(operation, statement, fn) {
  return tracer.startActiveSpan(`sqlite.${operation}`, (span) => {
    span.setAttribute('db.system', 'sqlite');
    span.setAttribute('db.operation', operation);
    span.setAttribute('db.statement', statement);

    try {
      return fn();
    } catch (error) {
      span.recordException(error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
      throw error;
    } finally {
      span.end();
    }
  });
}

function readCpuTimes(procPath) {
  const stat = fs.readFileSync(path.join(procPath, 'stat'), 'utf8');
  const line = stat.split('\n').find((row) => row.startsWith('cpu '));
  if (!line) {
    return null;
  }

  const values = line.trim().split(/\s+/).slice(1).map(Number);
  const idle = (values[3] || 0) + (values[4] || 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  return { idle, total };
}

function readMemory(procPath) {
  const meminfo = fs.readFileSync(path.join(procPath, 'meminfo'), 'utf8');
  const data = {};

  for (const line of meminfo.split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)/);
    if (match) {
      data[match[1]] = Number(match[2]) * 1024;
    }
  }

  return data;
}

function readNetwork(procPath) {
  // /proc/net apunta al netns del proceso lector; PID 1 del host garantiza el netns del host.
  const dev = fs.readFileSync(path.join(procPath, '1/net/dev'), 'utf8');
  const rows = [];

  for (const line of dev.split('\n').slice(2)) {
    const [name, rest] = line.split(':');
    if (!rest) {
      continue;
    }

    const device = name.trim();
    if (device === 'lo') {
      continue;
    }

    const fields = rest.trim().split(/\s+/).map(Number);
    rows.push({ device, received: fields[0], transmitted: fields[8] });
  }

  return rows;
}

function readTemperatures(sysPath) {
  const base = path.join(sysPath, 'class', 'thermal');

  let zones;
  try {
    zones = fs.readdirSync(base).filter((name) => /^thermal_zone\d+$/.test(name));
  } catch {
    return [];
  }

  const readings = [];
  for (const zone of zones) {
    try {
      const raw = fs.readFileSync(path.join(base, zone, 'temp'), 'utf8').trim();
      const millidegrees = Number(raw);
      if (!Number.isFinite(millidegrees)) {
        continue;
      }

      let sensor = zone;
      try {
        sensor = fs.readFileSync(path.join(base, zone, 'type'), 'utf8').trim() || zone;
      } catch {
        sensor = zone;
      }

      readings.push({ sensor, celsius: millidegrees / 1000 });
    } catch {
      // Un sensor ilegible no debe impedir la recolección del resto.
    }
  }

  return readings;
}

function initHostMetrics() {
  const procPath = process.env.HOST_PROC || '/host/proc';
  const sysPath = process.env.HOST_SYS || '/host/sys';
  const meter = metrics.getMeter('backend-host');

  let previousCpu = null;
  let lastCpuUsage = null;
  let readErrorLogged = false;
  let temperatureWarningLogged = false;

  const reportReadError = (error) => {
    if (!readErrorLogged) {
      readErrorLogged = true;
      logger.error('Host metrics read failed', {
        operation: 'host.metrics',
        'host.proc': procPath,
      }, error);
    }
  };

  meter.createObservableGauge('host_cpu_usage_ratio', {
    description: 'Uso de CPU del host (0-1)',
    unit: '1',
  }).addCallback((result) => {
    try {
      const current = readCpuTimes(procPath);
      if (!current) {
        return;
      }

      if (previousCpu && current.total > previousCpu.total) {
        const usage = 1 - (current.idle - previousCpu.idle) / (current.total - previousCpu.total);
        lastCpuUsage = Math.min(1, Math.max(0, usage));
        result.observe(lastCpuUsage);
      }

      previousCpu = current;
    } catch (error) {
      reportReadError(error);
    }
  });

  meter.createObservableGauge('host_memory_usage_ratio', {
    description: 'Uso de memoria RAM del host (0-1)',
    unit: '1',
  }).addCallback((result) => {
    try {
      const memory = readMemory(procPath);
      if (!memory.MemTotal) {
        return;
      }

      const available = memory.MemAvailable ?? (memory.MemFree + memory.Buffers + memory.Cached);
      const usage = (memory.MemTotal - available) / memory.MemTotal;
      result.observe(Math.min(1, Math.max(0, usage)));
    } catch (error) {
      reportReadError(error);
    }
  });

  meter.createObservableCounter('host_network_receive_bytes_total', {
    description: 'Bytes recibidos por las interfaces del host',
    unit: 'By',
  }).addCallback((result) => {
    try {
      for (const row of readNetwork(procPath)) {
        result.observe(row.received, { device: row.device });
      }
    } catch (error) {
      reportReadError(error);
    }
  });

  meter.createObservableCounter('host_network_transmit_bytes_total', {
    description: 'Bytes enviados por las interfaces del host',
    unit: 'By',
  }).addCallback((result) => {
    try {
      for (const row of readNetwork(procPath)) {
        result.observe(row.transmitted, { device: row.device });
      }
    } catch (error) {
      reportReadError(error);
    }
  });

  meter.createObservableGauge('host_temperature_celsius', {
    description: 'Temperatura de los sensores del host en grados Celsius',
    unit: 'Cel',
  }).addCallback((result) => {
    const readings = readTemperatures(sysPath);

    if (readings.length === 0) {
      if (!temperatureWarningLogged) {
        temperatureWarningLogged = true;
        logger.info('No temperature sensors found', {
          operation: 'host.metrics.temperature',
          'host.sys': sysPath,
        });
        logger.info('using CPU-based estimate', {
          operation: 'host.metrics.temperature',
          'host.sys': sysPath,
        });
      }

      const cpuUsage = lastCpuUsage ?? 0;
      const estimate = 40 + cpuUsage * 30 + (Math.random() * 2 - 1);
      result.observe(estimate, { sensor: 'cpu_estimated', simulated: 'true' });
      return;
    }

    for (const reading of readings) {
      result.observe(reading.celsius, { sensor: reading.sensor, simulated: 'false' });
    }
  });
}

function initTelemetry() {
  const baseUrl = (process.env.OPENOBSERVE_URL || 'http://openobserve:5080').replace(/\/+$/, '');
  const org = process.env.OPENOBSERVE_ORG || 'default';
  const endpoint = `${baseUrl}/api/${org}`;

  const credentials = Buffer.from(
    `${process.env.OPENOBSERVE_USER || ''}:${process.env.OPENOBSERVE_PASSWORD || ''}`
  ).toString('base64');
  const headers = { Authorization: `Basic ${credentials}` };

  const exportIntervalMillis = Number(process.env.OTEL_METRIC_EXPORT_INTERVAL || 5000);

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || 'backend',
    }),
    traceExporter: new OTLPTraceExporter({
      url: `${endpoint}/v1/traces`,
      headers,
    }),
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({
          url: `${endpoint}/v1/metrics`,
          headers,
        }),
        exportIntervalMillis,
      }),
    ],
    logRecordProcessors: [
      new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({
          url: `${endpoint}/v1/logs`,
          headers,
        }),
      }),
    ],
    instrumentations: [new HttpInstrumentation(), new ExpressInstrumentation()],
  });

  sdk.start();
  initHostMetrics();

  logger.info('Telemetry initialized', {
    operation: 'telemetry.init',
    'telemetry.endpoint': endpoint,
  });

  const shutdown = () => {
    sdk.shutdown().finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  return sdk;
}

module.exports = {
  initTelemetry,
  httpMetricsMiddleware,
  withDbSpan,
  logger,
};

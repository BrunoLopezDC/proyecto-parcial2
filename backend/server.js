const { initTelemetry, logger } = require('./telemetry');

initTelemetry();

const app = require('./app');

const PORT = 3000;
const HOST = '0.0.0.0';

app.listen(PORT, HOST, () => {
  logger.info('Backend listening', {
    operation: 'server.start',
    'server.address': HOST,
    'server.port': PORT,
  });
  console.log(`Backend listening on http://${HOST}:${PORT}`);
});

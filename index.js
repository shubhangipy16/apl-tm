/**
 * This file is a placeholder to prevent "Module Not Found" errors on some hosting platforms.
 * The actual entry point is server.ts, which is managed by npm start.
 */
console.log("Starting server via server.ts...");
import('./server.ts').catch(err => {
  console.error("Manual start failed. Please ensure you are using 'npm start' or 'tsx server.ts'.");
  process.exit(1);
});

#!/usr/bin/env node
'use strict';

const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { validateConfig } = require('../lib/config');
const { createMailer } = require('../lib/mailer');
const { createTemplates } = require('../lib/emails');
const { createOperations } = require('../lib/operations');

const root = path.join(__dirname, '..');
try { process.loadEnvFile(path.join(root, '.env')); } catch (error) {
  if (error.code !== 'ENOENT') console.warn(`Could not read .env: ${error.message}`);
}

function requestHealth(config, timeoutMs = 5000) {
  const host = ['0.0.0.0', '::', ''].includes(config.host) ? '127.0.0.1' : config.host;
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname: host, port: config.port, path: '/healthz', timeout: timeoutMs, headers: { Connection: 'close' } }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes <= 4096) chunks.push(chunk);
        else request.destroy(new Error('Health endpoint response was unexpectedly large'));
      });
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(new Error(`Health endpoint returned ${response.statusCode}`));
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (body.status !== 'ok') return reject(new Error('Health endpoint returned an unhealthy payload'));
          resolve();
        } catch (error) {
          reject(new Error(`Health endpoint returned invalid JSON: ${error.message}`));
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error(`Health check timed out after ${timeoutMs}ms`)));
    request.on('error', reject);
  });
}

async function main() {
  const config = validateConfig(process.env, { warn: message => console.warn(`Configuration warning: ${message}`) });
  const mailer = createMailer(config.email);
  const operations = createOperations({
    dataDir: config.dataDir,
    mailer,
    templates: createTemplates(config.siteUrl),
    notifyEmail: config.notifyEmail,
    siteUrl: config.siteUrl,
    alertCooldownMs: Math.max(30_000, Number(process.env.ADMIN_ALERT_COOLDOWN_MS) || 60 * 60_000)
  });
  const intervalMs = Math.max(1000, Number(process.env.HEALTH_CHECK_INTERVAL_MS) || 5000);
  const failureLimit = Math.max(1, Number(process.env.HEALTH_FAILURE_LIMIT) || 3);
  let child = null;
  let stopping = false;
  let failures = 0;
  let unhealthy = false;
  let attempt = 0;
  let checkRunning = false;

  operations.log('supervisor_started', { pid: process.pid, port: config.port, siteUrl: config.siteUrl });

  function start() {
    if (stopping) return;
    attempt += 1;
    failures = 0;
    const startedAt = Date.now();
    operations.log('server_start_requested', { attempt, pid: process.pid });
    child = spawn(process.execPath, [path.join(root, 'server.js')], {
      cwd: root,
      env: { ...process.env, SUPERVISED: '1' },
      stdio: ['ignore', 'inherit', 'inherit']
    });
    child.once('error', error => operations.problem('server_spawn_failed', { message: error.message, attempt }));
    child.once('exit', (code, signal) => {
      if (stopping) return;
      unhealthy = true;
      operations.problem('server_process_exited', {
        message: `Server process exited unexpectedly${signal ? ` on ${signal}` : ''}.`,
        exitCode: code,
        signal,
        attempt,
        runSeconds: Math.round((Date.now() - startedAt) / 1000)
      });
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempt - 1, 5));
      operations.log('server_restart_scheduled', { delayMs: delay, attempt: attempt + 1 });
      setTimeout(start, delay);
    });
  }

  async function check() {
    if (stopping || checkRunning || !child || child.exitCode !== null) return;
    checkRunning = true;
    try {
      await requestHealth(config);
      failures = 0;
      attempt = 0;
      if (unhealthy) {
        unhealthy = false;
        operations.log('server_health_recovered', { pid: child.pid, port: config.port });
        await operations.email({
          subject: 'Budget Bath website recovered',
          body: `The site recovered and answered /healthz on port ${config.port}.`,
          url: config.siteUrl
        });
      }
    } catch (error) {
      failures += 1;
      operations.log('server_health_failed', { failures, failureLimit, message: error.message, pid: child.pid }, 'warn');
      if (failures >= failureLimit && !unhealthy) {
        unhealthy = true;
        await operations.problem('server_health_down', {
          message: `The website failed ${failures} consecutive health checks: ${error.message}`,
          port: config.port,
          failures,
          pid: child.pid
        });
        operations.log('server_restart_requested', { reason: 'health_check_failure', pid: child.pid });
        child.kill('SIGTERM');
        setTimeout(() => { if (child && child.exitCode === null) child.kill('SIGKILL'); }, 10_000).unref();
      }
    } finally {
      checkRunning = false;
    }
  }

  start();
  const timer = setInterval(check, intervalMs);

  const stop = signal => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    operations.log('supervisor_stopping', { signal });
    if (child && child.exitCode === null) child.kill(signal);
    setTimeout(() => process.exit(0), 10000).unref();
    child?.once('exit', () => process.exit(0));
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

if (require.main === module) {
  main().catch(error => {
    console.error('Supervisor failed:', error);
    process.exitCode = 1;
  });
}

module.exports = { requestHealth, main };

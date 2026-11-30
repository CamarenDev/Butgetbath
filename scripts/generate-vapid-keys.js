#!/usr/bin/env node
'use strict';

const webpush = require('web-push');
const keys = webpush.generateVAPIDKeys();

if (process.argv.includes('--json')) {
  process.stdout.write(JSON.stringify(keys) + '\n');
} else {
  process.stdout.write(`VAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}\n`);
}

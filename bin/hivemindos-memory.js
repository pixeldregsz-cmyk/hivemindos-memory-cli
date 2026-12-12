#!/usr/bin/env node
'use strict';

const { run } = require('../lib/configure');

try {
  process.exitCode = run(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`Error: ${error && error.message ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

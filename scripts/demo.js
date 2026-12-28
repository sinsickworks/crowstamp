#!/usr/bin/env node
// Keep the original demo and repeat scripts on the installed CLI path.
import { main } from '../src/cli.js';

process.exitCode = await main(['demo', ...process.argv.slice(2)]);

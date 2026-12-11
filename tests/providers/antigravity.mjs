#!/usr/bin/env node
if(process.argv.includes("--version")){console.log("1.5.23");process.exit(0);}
import { run } from './agent.mjs';
run('antigravity');

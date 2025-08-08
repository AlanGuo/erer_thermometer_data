#!/usr/bin/env node
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Clean dist directory
console.log('Cleaning dist directory...');
execSync('rm -rf dist', { stdio: 'inherit' });

// Run TypeScript compilation normally
console.log('Compiling TypeScript...');
execSync('tsc', { stdio: 'inherit' });

// Keep the original directory structure
console.log('Keeping original directory structure...');

console.log('Build completed successfully!');
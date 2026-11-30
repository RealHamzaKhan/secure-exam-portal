#!/bin/sh
# Secure Exam Portal - Teacher Host starter for Mac and Linux.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js was not found on this computer."
  echo "  Install Node.js LTS from https://nodejs.org first, then run this file again."
  echo ""
  exit 1
fi

echo "Starting the Secure Exam Portal host..."
node server.js

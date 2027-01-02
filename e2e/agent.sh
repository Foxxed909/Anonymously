#!/usr/bin/env bash
# A stand-in agent for tests: edits files in bursts, pauses, then asks.
name=${1:-task}
say() { printf '\033[38;5;%sm%s\033[0m %s\n' "$1" "$2" "$3"; }
say 114 "●" "Working on: $name"
mkdir -p src
for round in 1 2; do
  for i in $(seq 1 14); do say 110 "  read" "src/module_$i.js"; sleep 0.07; done
  printf 'export const round = %s\n// %s\n' "$round" "$name" > src/session.js
  printf 'export function step%s() {\n  return %s\n}\n' "$round" "$round" >> "src/${name%% *}.js"
  sed -i "s/hello.*/hello from round $round/" README.md
  say 179 "  edit" "src/session.js"
  sleep 2.4
done
printf '\n Do you want to run the tests?\n \xe2\x9d\xaf 1. Yes\n   2. No\n'
read -r answer
say 114 "●" "You answered: $answer"
while read -r line; do say 114 "●" "Got: $line"; done

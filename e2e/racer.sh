#!/usr/bin/env bash
# A stand-in that answers one task differently each time it is asked: wrong,
# right, or right at length. Three in a row give one of each.
sleep 0.4
case $((ANONYMOUSLY_THREAD % 3)) in
  0) echo wrong > answer.txt ;;
  1) echo right > answer.txt ;;
  2) { echo right; seq 1 12; } > answer.txt ;;
esac
echo "Answered: $1"
while read -r line; do echo "Got: $line"; done

#!/bin/sh
# Verify the mathematical model, not the TypeScript implementation or chain.
set -eu

if ! command -v z3 >/dev/null 2>&1; then
  echo 'verify-money: z3 is required' >&2
  exit 1
fi

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! results=$(z3 -smt2 -T:90 "$script_dir/verify-money.smt2"); then
  echo 'verify-money: z3 failed or timed out' >&2
  exit 1
fi
expected='sat
unsat
unsat
unsat
unsat
unsat
unsat
unsat'
if [ "$results" != "$expected" ]; then
  printf 'verify-money: unexpected solver results:\n%s\n' "$results" >&2
  exit 1
fi
printf '%s\n' 'verify-money: witness SAT; all seven counterexamples UNSAT'

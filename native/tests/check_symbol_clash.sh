#!/bin/sh
# check_symbol_clash.sh <nm> <static library>...: fails when two of the libraries define the same strong global symbol.
# Linking them into one library keeps only one definition and says nothing, so one engine then runs the other's code.
nm=$1; shift
all=$(mktemp) || exit 1
trap 'rm -f "$all"' EXIT
for lib in "$@"; do
    "$nm" -g --defined-only "$lib" 2>/dev/null | awk '$2 ~ /^[TDBRC]$/ {print $3}' | sort -u > "$all.one"
    n=$(wc -l < "$all.one")
    if [ "$n" -eq 0 ]; then echo "FAIL: no symbols read from $lib"; rm -f "$all.one"; exit 1; fi
    echo "$n symbols in $lib"
    cat "$all.one" >> "$all"
done
rm -f "$all.one"
clash=$(sort "$all" | uniq -d)
if [ -n "$clash" ]; then echo "FAIL: defined by more than one library:"; echo "$clash"; exit 1; fi
echo "ok: no clash"

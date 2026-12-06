#!/bin/sh
# Starts the server in the background and restarts it when Rust code
# changes. Debug builds read web/ from disk, so site edits need no restart.
# Log: /tmp/nyctraincal-dev.log

if ! pgrep -f 'cargo watch' >/dev/null; then
    nohup cargo watch -w crates -w Cargo.toml -x 'run -p nyctraincal-server --bin nyctraincal' \
        >/tmp/nyctraincal-dev.log 2>&1 &
fi

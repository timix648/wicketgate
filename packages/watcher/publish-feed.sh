#!/usr/bin/env bash
# Publishes the W1 watcher's feed to github.com/timix648/wicketgate-feed every minute, so
# the board can read it from raw.githubusercontent.com. Waits until that repository exists.
set -u
REPO="git@github.com:timix648/wicketgate-feed.git"
SRC="${WICKETGATE_FEED_SRC:-$HOME/.wicketgate/feed-w1}"
DIR="${WICKETGATE_FEED_REPO:-$HOME/.wicketgate/feed-repo}"
SCRIPTS="$(cd "$(dirname "$0")/../scripts" && pwd)"   # absolute: the loop below changes directory
while true; do
  if [ ! -d "$DIR/.git" ]; then
    if timeout 60 git ls-remote "$REPO" >/dev/null 2>&1; then
      rm -rf "$DIR" && git clone -q "$REPO" "$DIR" 2>/dev/null || { mkdir -p "$DIR" && cd "$DIR" && git init -q -b main && git remote add origin "$REPO"; }
      echo "$(date -u +%FT%TZ) feed repo ready at $DIR"
    else
      echo "$(date -u +%FT%TZ) waiting for $REPO to be created"; sleep 300; continue
    fi
  fi
  if [ -d "$SRC" ] && ls "$SRC"/*.json >/dev/null 2>&1; then
    cp "$SRC"/*.json "$DIR"/
    # which rollups the pre-confirmers vouch for now (written by preconf-signer --status-file; read by the wallet and /preconf)
    # published only once ~/.wicketgate/publish-preconf exists (switched on at launch)
    [ -f "$HOME/.wicketgate/publish-preconf" ] && [ -f "$HOME/.wicketgate/preconf-status.json" ] && cp "$HOME/.wicketgate/preconf-status.json" "$DIR"/
    # heartbeat: when each watcher on this server last finished a full round, and whether it is running
    {
      printf '{"generatedAt":"%s","watchers":[' "$(date -u +%FT%TZ)"
      sep=""
      for w in w1:W1:rdk w2:W2:rdk w5:W5:independent; do
        id=${w%%:*}; rest=${w#*:}; tag=${rest%%:*}; reader=${rest#*:}
        f=$(ls -t "$HOME/.wicketgate/feed-$id"/*.json 2>/dev/null | grep -v alerts-sent | head -1)
        at=$([ -n "$f" ] && date -u -d "@$(stat -c %Y "$f")" +%FT%TZ || echo "")
        up=$(tmux has-session -t "=wicketgate-$id" 2>/dev/null && echo true || echo false)
        printf '%s{"id":"%s","lastRoundAt":"%s","running":%s,"reader":"%s"}' "$sep" "$tag" "$at" "$up" "$reader"; sep=","
      done
      printf ']}\n'
    } > "$DIR/heartbeat.json"
    # every 30 runs (about 30 minutes): a verified settlement receipt for every batch of our rollup
    n=$(( ${n:-0} + 1 ))
    if [ $(( n % 30 )) -eq 1 ]; then
      # in the background, one at a time, so a slow refresh never delays the feed itself
      ( cd "$SCRIPTS" && flock -n /tmp/wicketgate-receipts.lock env WICKETGATE_RECEIPTS_DIR="$DIR/receipts" timeout 900 npx tsx src/receipts-all.ts wicketgate-pay >/dev/null 2>&1 \
        && echo "$(date -u +%FT%TZ) receipts refreshed" || echo "$(date -u +%FT%TZ) receipts refresh failed or still running" ) &
    fi
    [ -f "$DIR/README.md" ] || printf '# Wicketgate watcher feed\n\nVerdicts and exit proofs published by a Wicketgate watcher every minute. See https://github.com/timix648/wicketgate.\n' > "$DIR/README.md"
    cd "$DIR"
    git add -A
    if ! git diff --cached --quiet; then
      git commit -q -m "Update the watcher feed. Written automatically by the W1 watcher."
      for i in 1 2 3 4; do timeout 120 git push -q -u origin main 2>/dev/null && break; sleep $((i * 5)); done
      echo "$(date -u +%FT%TZ) feed published"
    fi
  fi
  sleep 60
done

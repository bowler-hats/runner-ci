#!/usr/bin/env bash
# Stand-in for the runner's bin/Runner.Listener in stop-test.sh, launched by the runner's real run.sh. /work/mode says what
# it plays: `job` (a job runs, canceled and reported when the runner is asked to stop, as the real one does), `short` (the
# same, over by itself after 12 s), `late` (the same, with a worker that starts only 8 s after the listener), `stuck` (a job
# that nothing stops), `failed` (ends before any job), `done` (a job ends normally), `link` (it leaves a link to root's
# environment), `freeze` (it leaves a process that freezes the others of its user).
[ "$1" = run ] || { echo 2.0.0; exit 0; }
diag=/home/runner/_diag; mkdir -p "$diag"
echo "diagnostic line of the listener" > "$diag/Runner_20300101-000000-utc.log"
case "$(cat /work/mode)" in
  failed) exit 1 ;;
  "done")
    echo "diagnostic line of the job" > "$diag/Worker_20300101-000000-utc.log"
    echo "Running job: test"; exit 0 ;;
  link)
    ln -sf /proc/1/environ "$diag/Runner_20300101-000001-utc.log"; exit 0 ;;
  freeze)   # once run.sh is gone: before that, the longest duration of a job applies
    echo "Running job: test"
    setsid bash -c 'while grep -qsa "run\.sh.--jitconfig" /proc/[0-9]*/cmdline; do :; done
      while :; do for p in /proc/[0-9]*; do p=${p#/proc/}; [ "$p" = $$ ] || kill -STOP "$p"; done; done' >/dev/null 2>&1 &
    exit 0 ;;
  job | short | late)
    worker="" length=300; [ "$(cat /work/mode)" = job ] || length=12
    trap 'echo "listener: stop received"; sleep 2; [ -z "$worker" ] || kill "$worker"; echo canceled > /work/reported; exit 0' INT
    if [ "$(cat /work/mode)" = late ]; then echo "Job taken, no worker yet"; for _ in {1..16}; do sleep 0.5; done; fi
    ( trap '' INT; exec -a Runner.Worker sleep $length ) & worker=$!
    echo "Running job: test"; while kill -0 "$worker" 2>/dev/null; do wait "$worker"; done
    echo finished > /work/reported; exit 0 ;;
  stuck)
    trap '' INT TERM; echo "Running job: test"; while :; do sleep 1; done ;;
esac

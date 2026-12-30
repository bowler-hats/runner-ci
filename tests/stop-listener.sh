#!/usr/bin/env bash
# Stand-in for the runner's bin/Runner.Listener in stop-test.sh, launched by the runner's real run.sh. /work/mode says what
# it plays: `job` (a job runs, canceled and reported when the runner is asked to stop, as the real one does), `stuck` (a job
# that nothing stops), `failed` (ends before any job), `done` (a job ends normally, after leaving a link to root's environment).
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
  job)
    ( trap '' INT; exec -a Runner.Worker sleep 300 ) & worker=$!
    trap 'echo "listener: stop received"; sleep 2; kill "$worker"; echo canceled > /work/reported; exit 0' INT
    echo "Running job: test"; while :; do wait "$worker"; done ;;
  stuck)
    trap '' INT TERM; echo "Running job: test"; while :; do sleep 1; done ;;
esac

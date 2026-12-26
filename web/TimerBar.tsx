import { clockText, countsTo, shiftRest, type Timer, timerLabel } from "./timer.ts";

type TimerBarProps = {
  startedAt: number;
  /** Undefined: no open set. */
  minutesLeft: number | undefined;
  timer: Timer | undefined;
  now: number;
  inert: boolean;
  onTimer: (timer: Timer | undefined) => void;
  onStop: () => void;
};

export function TimerBar({ startedAt, minutesLeft, timer, now, inert, onTimer, onStop }: TimerBarProps) {
  return (
    <div className={timer ? "timer-bar timer-bar-running" : "timer-bar"} inert={inert}>
      <div className="timer-clock">
        <span>{clockText((now - startedAt) / 1000)}</span>
        <span>{minutesLeft === undefined ? "All sets logged" : `About ${minutesLeft} min left`}</span>
      </div>
      {timer && (
        // Keyed: a reused button would keep the focus under a new label.
        <div key={timer.kind} className="timer-run">
          <div>
            <p>{timerLabel(timer, now)}</p>
            <p className="num" role="timer">
              {clockText(Math.ceil((countsTo(timer, now) - now) / 1000))}
            </p>
          </div>
          <div className="timer-buttons">
            {timer.kind === "rest" ? (
              <>
                {[-15, 15].map((seconds) => (
                  <button
                    key={seconds}
                    className="btn"
                    onClick={() => onTimer(shiftRest(timer.endsAt, seconds, Date.now()))}
                  >
                    {seconds < 0 ? "−" : "+"}15 s
                  </button>
                ))}
                <button className="btn" onClick={() => onTimer(undefined)}>
                  Skip
                </button>
              </>
            ) : (
              <button className="btn" autoFocus onClick={onStop}>
                Stop
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

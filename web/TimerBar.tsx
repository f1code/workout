import { clockText, countsTo, shiftRest, soundReport, type Timer, timerLabel } from "./timer.ts";

type TimerBarProps = {
  startedAt: number;
  /** Undefined: no open set. */
  minutesLeft: number | undefined;
  timer: Timer | undefined;
  now: number;
  soundOff: boolean;
  inert: boolean;
  onTimer: (timer: Timer | undefined) => void;
  onStop: () => void;
};

/** The button goes away once the sound is on. The time takes its focus, so the user stays in the bar. */
const passFocus = (button: HTMLButtonElement) => () => {
  if (document.activeElement === button) document.querySelector<HTMLElement>("[role=timer]")?.focus();
};

export function TimerBar({ startedAt, minutesLeft, timer, now, soundOff, inert, onTimer, onStop }: TimerBarProps) {
  return (
    <div className={timer ? "timer-bar timer-bar-running" : "timer-bar"} inert={inert}>
      <div className="timer-clock">
        <span>{clockText((now - startedAt) / 1000)}</span>
        <span>{minutesLeft === undefined ? "No sets left" : `About ${minutesLeft} min left`}</span>
      </div>
      {timer && soundOff && (
        <div className="sound-off">
          <p role="alert">Sound off.</p>
          {/* No handler: any tap in the app turns the sound on. */}
          <button ref={passFocus} className="btn">Turn sound on</button>
        </div>
      )}
      {timer && <p className="small">Sound: {soundReport()}</p>}
      {timer && (
        // Keyed: a reused button would keep the focus under a new label.
        <div key={timer.kind} className="timer-run">
          <div>
            <p>{timerLabel(timer, now)}</p>
            <p className="num" role="timer" tabIndex={-1}>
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

import { type ComponentProps, type ReactNode, useEffect, useRef } from "react";

type SheetProps = {
  title: string;
  beside?: ReactNode;
  /** Beside Close. */
  action: ReactNode;
  /** Above Close, side by side. */
  choices?: ReactNode;
  onClose: () => void;
  children: ReactNode;
};

export function Sheet({ title, beside, action, choices, onClose, children }: SheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const pressedBackdrop = useRef(false);

  // Not autoFocus: it runs before showModal(), which then records the title as the element to refocus on close.
  useEffect(() => {
    dialogRef.current!.showModal();
    titleRef.current!.focus();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="sheet"
      aria-labelledby="sheet-title"
      onClose={onClose}
      // The content covers the dialog, so only the backdrop targets it, or a drag from the text to the backdrop.
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="sheet-content">
        <div className="sheet-text">
          <div className="sheet-head">
            <h2 ref={titleRef} id="sheet-title" tabIndex={-1}>
              {title}
            </h2>
            {beside}
          </div>
          {children}
        </div>
        <div className="sheet-actions">
          {choices && <div className="sheet-choices">{choices}</div>}
          <div className="start-row">
            <CloseButton className="btn">Close</CloseButton>
            {action}
          </div>
        </div>
      </div>
    </dialog>
  );
}

type CloseProps = { className: string; disabled?: boolean; onPick?: () => void; children: ReactNode };

/** Closes the sheet around it. */
export function CloseButton({ className, disabled, onPick, children }: CloseProps) {
  return (
    <button
      className={className}
      // Not disabled: that drops the focus when a countdown disables it.
      aria-disabled={disabled}
      onClick={(event) => {
        if (disabled) return;
        onPick?.();
        // Unmounting the dialog instead would not return the focus.
        event.currentTarget.closest("dialog")!.close();
      }}
    >
      {children}
    </button>
  );
}

type OpenerProps = Omit<ComponentProps<"button">, "onClick"> & { onOpen: () => void };

export function SheetOpener({ onOpen, ...props }: OpenerProps) {
  return (
    <button
      {...props}
      aria-haspopup="dialog"
      onClick={(event) => {
        // Safari does not focus a clicked button; the sheet returns focus here on close.
        event.currentTarget.focus();
        onOpen();
      }}
    />
  );
}

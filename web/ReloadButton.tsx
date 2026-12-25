/** The installed app has no browser reload control. */
export function ReloadButton() {
  return (
    <button className="btn" onClick={() => location.reload()}>
      Reload
    </button>
  );
}

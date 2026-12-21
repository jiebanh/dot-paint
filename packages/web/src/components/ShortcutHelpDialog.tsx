import { useEffect, useRef } from "react";
import { isShortcutKeyEvent } from "../shortcutKeys";
import { SHORTCUT_GROUPS } from "../shortcuts";

const KBD_STYLE = {
  display: "inline-block",
  padding: "0 6px",
  border: "1px solid #999",
  borderRadius: 4,
  background: "#f4f4f4",
  fontFamily: "monospace",
  whiteSpace: "nowrap",
} as const;

/** The shortcut list (issue #67): a button, and the `?` key from anywhere a shortcut works. */
export function ShortcutHelpDialog() {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // `?` is Shift+Slash on both US and JIS layouts; `key` covers the rest.
      // isShortcutKeyEvent also keeps it from reopening over an open dialog.
      if (!isShortcutKeyEvent(e) || !(e.key === "?" || (e.shiftKey && e.code === "Slash"))) return;
      e.preventDefault();
      dialogRef.current?.showModal();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <>
      <button type="button" onClick={() => dialogRef.current?.showModal()} title="keyboard shortcuts (?)">
        Shortcuts
      </button>
      <dialog ref={dialogRef}>
        <h2 style={{ marginTop: 0 }}>Keyboard shortcuts</h2>
        <p style={{ marginTop: 0, color: "#666" }}>
          Single keys work anywhere except while typing in a text field.
        </p>
        <table style={{ borderCollapse: "collapse" }}>
          {SHORTCUT_GROUPS.map((group) => (
            <tbody key={group.title}>
              <tr>
                <th colSpan={2} style={{ textAlign: "left", paddingTop: 12 }}>
                  {group.title}
                </th>
              </tr>
              {group.entries.map((entry) => (
                <tr key={entry.action}>
                  <td style={{ padding: "2px 16px 2px 0", verticalAlign: "top" }}>
                    {entry.keys.map((key, i) => (
                      <span key={key}>
                        {i > 0 && " / "}
                        <kbd style={KBD_STYLE}>{key}</kbd>
                      </span>
                    ))}
                  </td>
                  <td style={{ padding: "2px 0" }}>{entry.action}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
        <form method="dialog" style={{ marginTop: 16, textAlign: "right" }}>
          <button type="submit">Close</button>
        </form>
      </dialog>
    </>
  );
}

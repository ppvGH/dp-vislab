import { useEffect, useRef } from "react";

export function ConfirmPendulum({ angles, onConfirm, onCancel }: {
  angles: [number, number];
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = modal.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return <dialog ref={modal} className="confirm-pendulum" aria-labelledby="confirm-title"
    onCancel={(event) => { event.preventDefault(); onCancel(); }}>
    <h2 id="confirm-title">Play this pendulum?</h2>
    <p>θ₁ {(angles[0] * 180 / Math.PI).toFixed(2)}° · θ₂ {(angles[1] * 180 / Math.PI).toFixed(2)}°</p>
    <div className="dialog-actions">
      <button type="button" onClick={onCancel} autoFocus>Cancel</button>
      <button type="button" className="primary" onClick={onConfirm}>Play animation</button>
    </div>
  </dialog>;
}

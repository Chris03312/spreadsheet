import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

// In-app replacement for window.confirm / window.prompt: every add, update and
// delete confirmation is shown as a proper modal instead of a browser dialog.
const ConfirmContext = createContext(null);
// Lets live content inside a dialog's `details` disable and relabel its Confirm button (useConfirmButton).
const ButtonContext = createContext(() => {});
const FREE = { disabled: false, label: null };

export function ConfirmProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const [button, setButton] = useState(FREE);
  const resolver = useRef(null);

  const open = useCallback((options) => new Promise((resolve) => {
    resolver.current = resolve;
    setButton(FREE);
    setDialog({
      title: 'Are you sure?',
      message: '',
      details: null, // anything to show under the message
      confirmLabel: 'Confirm',
      cancelLabel: 'Cancel',
      danger: false,
      input: false,
      inputLabel: '',
      inputPlaceholder: '',
      inputValue: '',
      stacked: false, // full-width buttons, Confirm above Cancel
      ...options,
    });
  }), []);

  const finish = useCallback((result) => {
    const resolve = resolver.current;
    resolver.current = null;
    setDialog(null);
    if (resolve) resolve(result);
  }, []);

  const cancel = useCallback(() => finish(dialog && dialog.input ? null : false), [dialog, finish]);
  const accept = useCallback(() => {
    if (!dialog || button.disabled) return;
    finish(dialog.input ? dialog.inputValue : true);
  }, [dialog, button.disabled, finish]);

  useEffect(() => {
    if (!dialog) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      } else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { // on a button, Enter presses that button
        e.preventDefault();
        accept();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog, cancel, accept]);

  return (
    <ConfirmContext.Provider value={open}>
      {children}
      {dialog && (
        <div className="modal-overlay confirm-overlay">
          <div
            className="modal confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="confirm-title">{dialog.title}</h2>
            {dialog.message && <p className="confirm-message">{dialog.message}</p>}
            <ButtonContext.Provider value={setButton}>{dialog.details}</ButtonContext.Provider>
            {dialog.input && (
              <div className="form-group">
                {dialog.inputLabel && <label htmlFor="confirm-input">{dialog.inputLabel}</label>}
                <input
                  id="confirm-input"
                  type="text"
                  value={dialog.inputValue}
                  placeholder={dialog.inputPlaceholder}
                  autoFocus
                  onChange={(e) => setDialog((d) => ({ ...d, inputValue: e.target.value }))}
                />
              </div>
            )}
            <div className={`modal-actions${dialog.stacked ? ' confirm-stacked' : ''}`}>
              {dialog.cancelLabel && <button type="button" className="btn btn-secondary" onClick={cancel}>{dialog.cancelLabel}</button>}
              <button
                type="button"
                className={`btn ${dialog.danger ? 'btn-danger' : 'btn-primary'}`}
                onClick={accept}
                disabled={button.disabled}
                autoFocus={!dialog.input}
              >
                {button.label || dialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

// confirm({ title, message, details, confirmLabel, cancelLabel, danger }) -> Promise<boolean>
// cancelLabel: null leaves one button, for a notice.
export function useConfirm() {
  const open = useContext(ConfirmContext);
  if (!open) throw new Error('useConfirm must be used inside ConfirmProvider');
  return open;
}

// Inside a dialog's `details`: disables its Confirm button while `disabled`, and shows `label`
// on it in place of confirmLabel (null keeps confirmLabel).
export function useConfirmButton(disabled, label = null) {
  const setButton = useContext(ButtonContext);
  useEffect(() => {
    setButton({ disabled, label });
    return () => setButton(FREE);
  }, [disabled, label, setButton]);
}

// prompt({ title, message, inputLabel, defaultValue, confirmLabel }) -> Promise<string|null>
export function usePrompt() {
  const confirm = useConfirm();
  return (options = {}) => confirm({
    input: true,
    title: 'Enter a name',
    confirmLabel: 'Save',
    inputValue: options.defaultValue || '',
    ...options,
  });
}

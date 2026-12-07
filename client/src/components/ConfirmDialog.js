import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

// In-app replacement for window.confirm / window.prompt: every add, update and
// delete confirmation is shown as a proper modal instead of a browser dialog.
const ConfirmContext = createContext(null);

export function ConfirmProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const resolver = useRef(null);

  const open = useCallback((options) => new Promise((resolve) => {
    resolver.current = resolve;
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
    if (!dialog) return;
    finish(dialog.input ? dialog.inputValue : true);
  }, [dialog, finish]);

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
            {dialog.details}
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
            <div className="modal-actions">
              {dialog.cancelLabel && <button type="button" className="btn btn-secondary" onClick={cancel}>{dialog.cancelLabel}</button>}
              <button
                type="button"
                className={`btn ${dialog.danger ? 'btn-danger' : 'btn-primary'}`}
                onClick={accept}
                autoFocus={!dialog.input}
              >
                {dialog.confirmLabel}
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

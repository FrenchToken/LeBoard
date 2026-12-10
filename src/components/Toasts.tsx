import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { usePrivateText } from '../lib/privacy';
import { useUi } from '../state/ui';
import { say, useI18n } from '../i18n';

export function Toasts() {
  const { toasts, dismiss } = useUi();
  const { t } = useI18n();
  return (
    <div className="toasts" role="region" aria-label={t.toasts.region}>
      {toasts.map(toast => <ToastRow key={toast.id} toast={toast} dismiss={dismiss} />)}
    </div>
  );
}

/** One notification. Its title and detail go through the privacy gate (lib/privacy) on every page. */
function ToastRow({ toast, dismiss }: { toast: ReturnType<typeof useUi>['toasts'][number]; dismiss: (id: number) => void }) {
  const { t } = useI18n();
  const title = say(toast.title, t), detail = toast.detail ? say(toast.detail, t) : null;
  const { masked } = usePrivateText([title, detail]);
  const Icon = toast.tone === 'success' ? CircleCheck : toast.tone === 'danger' ? CircleAlert : Info;
  return (
          <div className={`toast toast--${toast.tone}${masked ? ' is-private' : ''}`} role={toast.tone === 'danger' ? 'alert' : 'status'}>
            <Icon size={16} className="toast__icon" aria-hidden="true" />
            <div className="toast__text">
              <p className="toast__title">{masked ? t.privacy.notification : title}</p>
              {detail && !masked && <p className="toast__detail">{detail}</p>}
            </div>
            {toast.action && (
              <button type="button" className="btn btn--secondary btn--sm toast__action" onClick={() => { toast.action!.run(); dismiss(toast.id); }}>
                {say(toast.action.label, t)}
              </button>
            )}
            <button type="button" className="icon-btn icon-btn--sm" onClick={() => dismiss(toast.id)} aria-label={t.toasts.dismiss}>
              <X size={14} />
            </button>
          </div>
  );
}

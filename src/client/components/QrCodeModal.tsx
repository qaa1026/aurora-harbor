import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, QrCode, X } from 'lucide-react';
import { useLang } from '../lib/i18n';

interface QrCodeModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  value: string;
  onClose: () => void;
}

/**
 * 商用级离线二维码弹窗组件
 */
export const QrCodeModal: React.FC<QrCodeModalProps> = ({
  open,
  title,
  subtitle,
  value,
  onClose,
}) => {
  const { t } = useLang();
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !value) return;
    QRCode.toDataURL(value, {
      width: 300,
      margin: 2,
      color: { dark: '#090d16', light: '#ffffff' },
    })
      .then(setDataUrl)
      .catch(() => setDataUrl(''));
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function handleCopy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#0d121d] p-6 shadow-2xl ring-1 ring-white/5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange-500/15 text-orange-400">
              <QrCode className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">{title}</h3>
              {subtitle && (
                <p className="mt-0.5 text-xs leading-relaxed text-slate-400">
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/5 hover:text-white"
            aria-label={t('关闭', 'Close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col items-center rounded-2xl bg-white p-4 shadow-inner">
          {dataUrl ? (
            <img
              src={dataUrl}
              alt={title}
              className="h-56 w-56 rounded-lg object-contain"
            />
          ) : (
            <div className="flex h-56 w-56 items-center justify-center text-xs text-slate-500">
              {t('正在本地生成二维码...', 'Generating QR code locally...')}
            </div>
          )}
        </div>

        <p className="mt-3 text-center text-[11px] text-slate-500">
          {t(
            '二维码由浏览器本地离线渲染，链接不会经过任何第三方服务',
            'Rendered offline in your browser — never sent to third-party servers'
          )}
        </p>

        <div className="mt-4 flex items-center gap-2">
          <input
            type="text"
            readOnly
            value={value}
            className="w-full truncate rounded-xl border border-white/10 bg-[#07090f] px-3 py-2 font-mono text-xs text-slate-300 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-orange-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-orange-400"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" />
                {t('已复制', 'Copied')}
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                {t('复制', 'Copy')}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

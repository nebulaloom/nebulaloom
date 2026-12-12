import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';

export function ScanQr({ value, label }: { value: string; label: string }) {
  const { l } = useI18n();
  const [image, setImage] = useState<{ value: string; src: string }>();
  useEffect(() => {
    let active = true;
    import('qrcode')
      .then(({ default: qr }) => qr.toDataURL(value, { width: 512, margin: 4 }))
      .then((src) => {
        if (active) setImage({ value, src });
      })
      .catch(() => {
        if (active) setImage({ value, src: '' });
      });
    return () => {
      active = false;
    };
  }, [value]);
  if (image?.value !== value) return <p role="status">{l('正在生成…', 'Generating…')}</p>;
  return image.src ? (
    <img src={image.src} alt={label} className="mx-auto my-3 w-56 max-w-full rounded-xl" />
  ) : (
    <p role="alert">{l('无法生成二维码，请复制文字。', 'QR unavailable. Copy the text instead.')}</p>
  );
}

/*
 * "Jak zapnout HTTPS" (web only): a short how-to under the warnings that say a secret is stored unencrypted, because
 * the browser allows WebCrypto only in a secure context. Inline (an expandable section of the warning), so it works
 * inside sheets and dialogs too, and without a connection: it names the address the app is open on and shows the
 * reverse proxy configuration for it.
 */
import { t } from '@/i18n/i18n';
import { Icon } from '../Icon';

/** The host:port the app is open on (the upstream of the reverse proxy), or a placeholder. */
function currentUpstream(): string {
  if (typeof window === 'undefined') return '192.168.1.10:8090';
  return window.location.host || '192.168.1.10:8090';
}

/** A Caddyfile for [upstream]: Caddy gets and renews the certificate itself. */
export function caddyExample(upstream: string): string {
  return `lampyris.example.com {\n  reverse_proxy ${upstream}\n}`;
}

/** The nginx server block for [upstream] (the certificate comes from elsewhere, e.g. certbot). */
export function nginxExample(upstream: string): string {
  return [
    'server {',
    '  listen 443 ssl;',
    '  server_name lampyris.example.com;',
    '  ssl_certificate     /etc/letsencrypt/live/lampyris.example.com/fullchain.pem;',
    '  ssl_certificate_key /etc/letsencrypt/live/lampyris.example.com/privkey.pem;',
    '  add_header Strict-Transport-Security "max-age=31536000" always;',
    '  client_max_body_size 50m;',
    '  location / {',
    `    proxy_pass http://${upstream};`,
    '    proxy_set_header Host $host;',
    '    proxy_set_header X-Forwarded-Proto https;',
    '  }',
    '}',
  ].join('\n');
}

export function HttpsHowTo() {
  const upstream = currentUpstream();
  return (
    <details className="lp-howto">
      <summary className="lp-howto-summary">
        <Icon icon="HelpOutline" size={18} />
        {t('web_https_howto')}
      </summary>
      <div className="lp-howto-body">
        <p>{t('web_https_why')}</p>
        <ol>
          <li>{t('web_https_step_name')}</li>
          <li>
            {t('web_https_step_caddy')}
            <pre className="lp-code">{caddyExample(upstream)}</pre>
          </li>
          <li>
            {t('web_https_step_other')}
            <pre className="lp-code">{nginxExample(upstream)}</pre>
          </li>
          <li>{t('web_https_step_port', upstream)}</li>
          <li>{t('web_https_step_open')}</li>
        </ol>
        <p>{t('web_https_local')}</p>
      </div>
    </details>
  );
}

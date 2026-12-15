const fs = require('fs');
const path = require('path');
const https = require('https');
let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch (_) {
  // Optional fallback if nodemailer is not installed
}

// Lightweight local .env loader (never committed to git; Vercel uses native env vars)
(function loadLocalDotEnv() {
  try {
    const envPath = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (_) {
    // ignore local .env read errors
  }
})();

/**
 * Resolves the public base URL of the app from env or incoming HTTP request headers.
 */
function resolveBaseUrl(req) {
  if (process.env.PUBLIC_APP_URL) {
    return process.env.PUBLIC_APP_URL.replace(/\/+$/, '');
  }
  if (req && req.headers) {
    if (req.headers.origin && /^https?:\/\//i.test(req.headers.origin)) {
      return req.headers.origin.replace(/\/+$/, '');
    }
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    if (host) {
      const proto = req.headers['x-forwarded-proto'] || (host.includes('localhost') ? 'http' : 'https');
      return `${proto}://${host}`.replace(/\/+$/, '');
    }
  }
  return 'https://trading-seven-ochre.vercel.app';
}

/**
 * Parses "Display Name <address@domain.com>" or plain "address@domain.com".
 */
function parseSender(rawFrom, fallbackName = 'Forbes Secrets') {
  const clean = String(rawFrom || '').trim();
  const match = clean.match(/^(.*?)<([^>]+)>$/);
  if (match) {
    return {
      name: match[1].trim().replace(/^["']|["']$/g, '') || fallbackName,
      email: match[2].trim()
    };
  }
  return {
    name: fallbackName,
    email: clean || 'onboarding@resend.dev'
  };
}

/**
 * Builds the dark/gold institutional HTML welcome email matching Forbes Secrets branding.
 */
function buildWelcomeHtml(recipientEmail, baseUrl) {
  const dashboardUrl = `${baseUrl}/dashboard.html`;
  const academyUrl = `${baseUrl}/academia.html`;
  const pdfUrl = `${baseUrl}/SMC_Guide_Forbes_Secrets.pdf`;

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Bienvenido a Forbes Secrets</title>
</head>
<body style="margin:0;padding:0;background-color:#0a0d12;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e6edf3;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0a0d12;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background-color:#121720;border:1px solid #2b3442;border-radius:14px;overflow:hidden;">
          <!-- Header -->
          <tr>
            <td style="padding:26px 30px 20px 30px;border-bottom:1px solid rgba(255,215,0,0.22);background:linear-gradient(180deg,#181f2c 0%,#121720 100%);">
              <div style="font-family:Consolas,'Courier New',monospace;font-size:11px;letter-spacing:1.5px;color:#ffd700;font-weight:700;text-transform:uppercase;">
                FORBES SECRETS &middot; ACCESO EARLY ACCESS CONCEDIDO
              </div>
              <h1 style="margin:10px 0 6px 0;font-size:24px;line-height:1.25;color:#ffffff;font-family:Georgia,'Times New Roman',serif;">
                Bienvenido al C&oacute;digo del <span style="color:#ffd700;">Dinero Inteligente</span>
              </h1>
              <p style="margin:0;font-size:13.5px;color:#9ca3af;line-height:1.5;">
                Tu correo <strong style="color:#e6edf3;">${recipientEmail}</strong> ya tiene acceso activo a la Terminal Institucional BTC/USDT y a la Academia Interactiva.
              </p>
            </td>
          </tr>

          <!-- Intro & PDF Box -->
          <tr>
            <td style="padding:24px 30px 10px 30px;">
              <div style="background-color:#1c1910;border:1px solid rgba(255,215,0,0.35);border-radius:10px;padding:18px 20px;">
                <div style="font-size:12px;font-weight:700;color:#ffd700;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">
                  Manual Oficial Adjunto (6 P&aacute;ginas &middot; PDF)
                </div>
                <p style="margin:0 0 14px 0;font-size:13.5px;line-height:1.55;color:#d1d5db;">
                  Te hemos adjuntado en este correo una copia permanente de <strong style="color:#ffffff;">El C&oacute;digo del Dinero Inteligente en Bitcoin (SMC &middot; ICT &middot; ORB)</strong> con la jerarqu&iacute;a <strong>P1 &raquo; P2 &raquo; P3</strong>, horarios de Killzones NY/Chile y tu Checklist Pre-Trade de 7 puntos.
                </p>
                <a href="${pdfUrl}" style="display:inline-block;background-color:#ffd700;color:#0d1117;text-decoration:none;font-weight:700;font-size:13px;padding:10px 18px;border-radius:7px;">
                  Descargar Manual Oficial (PDF) &raquo;
                </a>
              </div>
            </td>
          </tr>

          <!-- 3-Step Quickstart -->
          <tr>
            <td style="padding:16px 30px 10px 30px;">
              <h2 style="margin:0 0 12px 0;font-size:15px;color:#ffffff;">
                Tu Ruta Recomendada para tus Primeras 48 Horas:
              </h2>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="padding:11px 14px;background-color:#161d27;border-left:3px solid #3fb950;border-radius:6px;margin-bottom:10px;">
                    <div style="font-size:13px;font-weight:700;color:#3fb950;">1. Lee las P&aacute;ginas 2 y 6 del Manual PDF</div>
                    <div style="font-size:12.5px;color:#b1bac4;margin-top:3px;line-height:1.45;">
                      Aprende por qu&eacute; nunca operamos en contra de la Prioridad 1 (Tendencia Macro 1.000 velas + Volumen) y ten a mano el Checklist de 7 Puntos.
                    </div>
                  </td>
                </tr>
                <tr><td style="height:9px;"></td></tr>
                <tr>
                  <td style="padding:11px 14px;background-color:#161d27;border-left:3px solid #58a6ff;border-radius:6px;">
                    <div style="font-size:13px;font-weight:700;color:#58a6ff;">2. Entrena sin riesgo en la Academia Interactiva</div>
                    <div style="font-size:12.5px;color:#b1bac4;margin-top:3px;line-height:1.45;">
                      Mira el Video Presentaci&oacute;n, recorre la Ruta de 12 m&oacute;dulos y practica en <em>Actividades de Pr&aacute;ctica</em> (Caza en el Gr&aacute;fico y Simulador Vela a Vela).
                    </div>
                  </td>
                </tr>
                <tr><td style="height:9px;"></td></tr>
                <tr>
                  <td style="padding:11px 14px;background-color:#161d27;border-left:3px solid #bc8cff;border-radius:6px;">
                    <div style="font-size:13px;font-weight:700;color:#bc8cff;">3. Opera con Precisi&oacute;n en el Gr&aacute;fico de 1.000 Velas</div>
                    <div style="font-size:12.5px;color:#b1bac4;margin-top:3px;line-height:1.45;">
                      Tu gr&aacute;fico inicia 100% limpio: activa <strong>Capas Esenciales</strong> con un clic, revisa el Centinela de Noticias y sigue las tarjetas ordenadas P1 &raquo; P2 &raquo; P3.
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Action Buttons -->
          <tr>
            <td align="center" style="padding:18px 30px 26px 30px;">
              <a href="${dashboardUrl}" style="display:inline-block;background:linear-gradient(135deg,#3fb950,#2ea043);color:#ffffff;text-decoration:none;font-weight:700;font-size:13.5px;padding:12px 22px;border-radius:8px;margin:4px 6px;">
                Abrir Terminal 1.000 Velas &raquo;
              </a>
              <a href="${academyUrl}" style="display:inline-block;background-color:#1f2937;border:1px solid #374151;color:#ffd700;text-decoration:none;font-weight:700;font-size:13.5px;padding:11px 20px;border-radius:8px;margin:4px 6px;">
                Ir a la Academia Interactiva
              </a>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:16px 30px;background-color:#0d1117;border-top:1px solid #21262d;font-size:11.5px;color:#6e7681;line-height:1.5;">
              <strong style="color:#8b949e;">Forbes Secrets &middot; Metodolog&iacute;a Diego Salda&ntilde;o</strong><br/>
              Aviso Legal: Contenido estrictamente educativo y anal&iacute;tico. Operar criptoactivos conlleva alto riesgo y no constituye asesor&iacute;a financiera.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Minimal Promise wrapper around Node's native https.request (zero external npm packages).
 */
function postJsonHttps(hostname, apiPath, headers, payloadObj) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const req = https.request(
      {
        hostname,
        port: 443,
        path: apiPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          ...headers
        },
        timeout: 8000
      },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed = raw;
          try {
            parsed = JSON.parse(raw);
          } catch (_) {
            // keep raw text
          }
          resolve({ statusCode: res.statusCode, body: parsed });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Email API request timed out (8s)'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/**
 * Loads the 6-page PDF Guide as base64 if present on disk so the client receives it attached.
 */
function loadPdfBase64() {
  try {
    const pdfPath = path.join(__dirname, '..', 'public', 'SMC_Guide_Forbes_Secrets.pdf');
    if (fs.existsSync(pdfPath)) {
      return fs.readFileSync(pdfPath).toString('base64');
    }
  } catch (err) {
    console.warn('[WelcomeEmail] Could not read PDF for attachment:', err.message);
  }
  return null;
}

/**
 * Sends the automated Welcome Email + PDF Guide attachment via Resend or Brevo HTTP API.
 * Gracefully degrades (never throws) when API keys are not yet configured in environment variables.
 *
 * Supported Environment Variables:
 *   - RESEND_API_KEY: API key from https://resend.com (recommended with custom domain)
 *   - BREVO_API_KEY:  API key from https://brevo.com  (works even with a single verified gmail/email without custom domain)
 *   - WELCOME_FROM_EMAIL: e.g. "Forbes Secrets <acceso@tudominio.com>"
 *   - PUBLIC_APP_URL: Optional fixed public URL (auto-detected from request headers if omitted)
 */
async function sendWelcomeEmail(recipientEmail, { req = null } = {}) {
  const cleanEmail = String(recipientEmail || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { sent: false, provider: null, reason: 'invalid_email' };
  }

  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailPass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const brevoKey = (process.env.BREVO_API_KEY || '').trim();

  if (!gmailUser && !resendKey && !brevoKey) {
    console.log(`[WelcomeEmail] Omitido para ${cleanEmail}: configura GMAIL_USER + GMAIL_APP_PASSWORD (o RESEND_API_KEY / BREVO_API_KEY) para activar el envío automático.`);
    return { sent: false, provider: null, reason: 'missing_credentials' };
  }

  const baseUrl = resolveBaseUrl(req);
  const subject = 'Bienvenido a Forbes Secrets — Tu Acceso + Manual Oficial SMC/ORB (PDF)';
  const html = buildWelcomeHtml(cleanEmail, baseUrl);
  const pdfPath = path.join(__dirname, '..', 'public', 'SMC_Guide_Forbes_Secrets.pdf');
  const hasLocalPdf = fs.existsSync(pdfPath);
  const pdfBase64 = hasLocalPdf ? loadPdfBase64() : null;
  const attachmentFilename = 'Guia_Oficial_Forbes_Secrets_SMC_ORB.pdf';

  try {
    // Option 1 (Recommended without custom domain): Direct Gmail SMTP via App Password (500/day free, 0 KYC delay)
    if (gmailUser && gmailPass && nodemailer) {
      const transporter = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: {
          user: gmailUser,
          pass: gmailPass
        }
      });

      const fromDisplay = (process.env.WELCOME_FROM_EMAIL || `"Forbes Secrets" <${gmailUser}>`).trim();
      const mailOptions = {
        from: fromDisplay,
        to: cleanEmail,
        subject,
        html,
        attachments: hasLocalPdf
          ? [{ filename: attachmentFilename, path: pdfPath }]
          : (/^https:\/\//i.test(baseUrl)
              ? [{ filename: attachmentFilename, path: `${baseUrl}/SMC_Guide_Forbes_Secrets.pdf` }]
              : [])
      };

      const info = await transporter.sendMail(mailOptions);
      console.log(`[WelcomeEmail] Enviado vía Gmail SMTP a ${cleanEmail} (id: ${info && info.messageId})`);
      return { sent: true, provider: 'gmail', id: info && info.messageId };
    }

    // Option 2: Resend REST API (https://api.resend.com/emails)
    if (resendKey) {
      const fromHeader = (process.env.WELCOME_FROM_EMAIL || 'Forbes Secrets <onboarding@resend.dev>').trim();
      const payload = {
        from: fromHeader,
        to: [cleanEmail],
        subject,
        html
      };

      if (pdfBase64) {
        payload.attachments = [{ filename: attachmentFilename, content: pdfBase64 }];
      } else if (/^https:\/\//i.test(baseUrl)) {
        payload.attachments = [{ filename: attachmentFilename, path: `${baseUrl}/SMC_Guide_Forbes_Secrets.pdf` }];
      }

      const resp = await postJsonHttps(
        'api.resend.com',
        '/emails',
        { Authorization: `Bearer ${resendKey}` },
        payload
      );

      if (resp.statusCode >= 200 && resp.statusCode < 300) {
        console.log(`[WelcomeEmail] Enviado vía Resend a ${cleanEmail} (id: ${resp.body && resp.body.id})`);
        return { sent: true, provider: 'resend', id: resp.body && resp.body.id };
      }

      console.warn('[WelcomeEmail] Respuesta no exitosa de Resend:', resp.statusCode, resp.body);
      return { sent: false, provider: 'resend', statusCode: resp.statusCode, details: resp.body };
    }

    // Option B: Brevo Transactional Email API (https://api.brevo.com/v3/smtp/email)
    if (brevoKey) {
      const sender = parseSender(process.env.WELCOME_FROM_EMAIL, 'Forbes Secrets');
      if (!process.env.WELCOME_FROM_EMAIL) {
        console.warn('[WelcomeEmail] BREVO_API_KEY detectada pero falta WELCOME_FROM_EMAIL (correo remitente verificado en Brevo).');
        return { sent: false, provider: 'brevo', reason: 'missing_welcome_from_email' };
      }

      const payload = {
        sender,
        to: [{ email: cleanEmail }],
        subject,
        htmlContent: html
      };

      if (pdfBase64) {
        payload.attachment = [{ name: attachmentFilename, content: pdfBase64 }];
      }

      const resp = await postJsonHttps(
        'api.brevo.com',
        '/v3/smtp/email',
        { 'api-key': brevoKey, accept: 'application/json' },
        payload
      );

      if (resp.statusCode >= 200 && resp.statusCode < 300) {
        console.log(`[WelcomeEmail] Enviado vía Brevo a ${cleanEmail}`);
        return { sent: true, provider: 'brevo', id: resp.body && resp.body.messageId };
      }

      console.warn('[WelcomeEmail] Respuesta no exitosa de Brevo:', resp.statusCode, resp.body);
      return { sent: false, provider: 'brevo', statusCode: resp.statusCode, details: resp.body };
    }
  } catch (err) {
    console.error('[WelcomeEmail] Error enviando correo de bienvenida:', err.message);
    return { sent: false, reason: 'network_error', details: err.message };
  }

  return { sent: false, provider: null, reason: 'unhandled' };
}

module.exports = { sendWelcomeEmail };

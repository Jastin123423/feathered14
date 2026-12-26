// functions/utils/_brevo.ts
// Transactional password-reset email delivery via Brevo REST API.

const BREVO_SMTP_ENDPOINT = "https://api.brevo.com/v3/smtp/email";
const SENDER_NAME = "Feathered Social";
const SENDER_EMAIL = "me@featheredsocial.site";
const RESET_SUBJECT = "Reset Your Feathered Social Password";
const APP_LOGO_URL = "https://media.featheredsocial.site/file_00000000fcd8820ebece7f0c251fccf1.png";
const APP_WEBSITE_URL = "https://featheredsocial.site";

function escapeHtml(input: string): string {
  return String(input || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildPasswordResetEmailHtml(params: {
  recipientName: string;
  resetUrl: string;
}): string {
  const safeName = escapeHtml(params.recipientName || "there");
  const safeUrl = escapeHtml(params.resetUrl);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="dark light" />
  <meta name="supported-color-schemes" content="dark light" />
  <title>${RESET_SUBJECT}</title>
</head>
<body style="margin:0;padding:0;background-color:#050B18;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#E2E8F0;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
    Use this link to reset your Feathered Social password. This link expires in 15 minutes.
  </div>

  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#050B18;width:100%;">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:560px;background-color:#0B1120;border:1px solid #1E293B;border-radius:16px;overflow:hidden;">
          <!-- Brand Header -->
          <tr>
            <td align="center" style="padding:32px 32px 24px 32px;border-bottom:1px solid #1E293B;background-color:#070E1F;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="vertical-align:middle;padding-right:10px;">
                    <img
                      src="${APP_LOGO_URL}"
                      alt="Feathered Social"
                      width="38"
                      height="38"
                      style="display:block;width:38px;height:38px;border-radius:50%;border:0;outline:none;text-decoration:none;"
                    />
                  </td>
                  <td style="vertical-align:middle;">
                    <span style="font-size:24px;font-weight:800;letter-spacing:-0.02em;color:#1877F2;line-height:1;">
                      Feathered
                    </span>
                    <span style="display:block;font-size:11px;font-weight:600;letter-spacing:0.12em;text-transform:uppercase;color:#64748B;margin-top:2px;">
                      Social Network
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding:36px 32px 28px 32px;">
              <h1 style="margin:0 0 14px 0;font-size:24px;font-weight:700;line-height:1.3;color:#F8FAFC;letter-spacing:-0.01em;">
                Reset your password
              </h1>

              <p style="margin:0 0 16px 0;font-size:15px;line-height:1.65;color:#CBD5E1;">
                Hi ${safeName},
              </p>

              <p style="margin:0 0 26px 0;font-size:15px;line-height:1.65;color:#CBD5E1;">
                We received a request to reset the password for your Feathered Social account. Click the button below to choose a new password.
              </p>

              <!-- Primary CTA Button -->
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                <tr>
                  <td align="center" style="padding:4px 0 28px 0;">
                    <a
                      href="${safeUrl}"
                      target="_blank"
                      rel="noopener noreferrer"
                      style="display:inline-block;background-color:#1877F2;color:#FFFFFF;font-size:16px;font-weight:700;text-decoration:none;padding:15px 36px;border-radius:10px;line-height:1;letter-spacing:0.01em;"
                    >
                      Reset Password
                    </a>
                  </td>
                </tr>
              </table>

              <!-- 15-Minute Expiry Notice -->
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#0F172A;border:1px solid #1E293B;border-radius:10px;margin-bottom:22px;">
                <tr>
                  <td style="padding:16px 18px;">
                    <p style="margin:0 0 4px 0;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#38BDF8;">
                      Link expires in 15 minutes
                    </p>
                    <p style="margin:0;font-size:14px;line-height:1.6;color:#CBD5E1;">
                      For your security, this password-reset link is valid for <strong style="color:#F8FAFC;">15 minutes</strong> and can only be used once. If it expires, you can request a fresh link from the login screen.
                    </p>
                  </td>
                </tr>
              </table>

              <!-- Fallback URL -->
              <p style="margin:0 0 8px 0;font-size:13px;line-height:1.5;color:#94A3B8;">
                If the button above doesn&rsquo;t work, copy and paste this link into your browser:
              </p>
              <p style="margin:0 0 24px 0;font-size:12px;line-height:1.5;color:#38BDF8;word-break:break-all;">
                <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="color:#38BDF8;text-decoration:underline;">
                  ${safeUrl}
                </a>
              </p>

              <!-- Security Notice -->
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-top:1px solid #1E293B;">
                <tr>
                  <td style="padding-top:20px;">
                    <p style="margin:0 0 6px 0;font-size:13px;font-weight:700;color:#F8FAFC;">
                      Didn&rsquo;t request this password reset?
                    </p>
                    <p style="margin:0;font-size:13px;line-height:1.6;color:#94A3B8;">
                      You can safely ignore this email. Your current Feathered Social password will remain unchanged, and no one can access your account without opening this link. Never share this email or reset link with anyone.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td align="center" style="padding:20px 32px 26px 32px;background-color:#070E1F;border-top:1px solid #1E293B;">
              <p style="margin:0 0 6px 0;font-size:12px;color:#64748B;">
                Sent by <strong style="color:#94A3B8;">Feathered Social</strong>
              </p>
              <p style="margin:0;font-size:12px;color:#64748B;">
                <a href="${APP_WEBSITE_URL}" target="_blank" rel="noopener noreferrer" style="color:#94A3B8;text-decoration:none;">
                  ${APP_WEBSITE_URL}
                </a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildPasswordResetEmailText(params: {
  recipientName: string;
  resetUrl: string;
}): string {
  const name = params.recipientName || "there";
  return [
    "FEATHERED SOCIAL — PASSWORD RESET",
    "",
    `Hi ${name},`,
    "",
    "We received a request to reset the password for your Feathered Social account.",
    "Open the link below to create a new password:",
    "",
    params.resetUrl,
    "",
    "IMPORTANT: This single-use reset link expires in 15 minutes.",
    "",
    "Didn't request this password reset?",
    "You can safely ignore this email. Your current password will remain unchanged. Never share this link with anyone.",
    "",
    "Feathered Social",
    APP_WEBSITE_URL,
  ].join("\n");
}

export async function sendPasswordResetEmail(params: {
  apiKey: string;
  toEmail: string;
  toName?: string;
  resetUrl: string;
}): Promise<{ ok: boolean; status: number; messageId?: string; error?: string }> {
  const recipientName = String(params.toName || "").trim() || "Feathered Member";

  const payload = {
    sender: {
      name: SENDER_NAME,
      email: SENDER_EMAIL,
    },
    to: [
      {
        email: params.toEmail,
        name: recipientName,
      },
    ],
    subject: RESET_SUBJECT,
    htmlContent: buildPasswordResetEmailHtml({
      recipientName,
      resetUrl: params.resetUrl,
    }),
    textContent: buildPasswordResetEmailText({
      recipientName,
      resetUrl: params.resetUrl,
    }),
  };

  const response = await fetch(BREVO_SMTP_ENDPOINT, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "api-key": params.apiKey,
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text().catch(() => "");
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: parsed?.message || text || `Brevo returned HTTP ${response.status}`,
    };
  }

  return {
    ok: true,
    status: response.status,
    messageId: parsed?.messageId,
  };
}

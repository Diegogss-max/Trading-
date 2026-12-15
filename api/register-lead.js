const fs = require('fs');
const path = require('path');
const { sendWelcomeEmail } = require('../server/welcomeEmail');

module.exports = async (req, res) => {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  // Handle pre-flight OPTIONS request
  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { email } = body;
    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Email inválido o no suministrado' });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    console.log(`[MVP VALIDATION] Nuevo lead registrado en Vercel: ${normalizedEmail}`);

    // On Vercel serverless, we can write to /tmp as a transient storage
    const leadsPath = path.join('/tmp', 'leads.json');
    let leads = [];
    
    if (fs.existsSync(leadsPath)) {
      try {
        const fileData = fs.readFileSync(leadsPath, 'utf8');
        leads = JSON.parse(fileData);
      } catch (err) {
        console.error('Error reading /tmp/leads file:', err.message);
      }
    }

    const exists = leads.some(lead => lead.email.toLowerCase() === normalizedEmail);
    if (!exists) {
      leads.push({
        email: normalizedEmail,
        timestamp: new Date().toISOString()
      });
      try {
        fs.writeFileSync(leadsPath, JSON.stringify(leads, null, 2), 'utf8');
      } catch (writeErr) {
        console.warn('Could not write persistent file in ephemeral Vercel environment:', writeErr.message);
      }
    }

    // Dispatch automated Welcome Email + PDF Guide attachment if RESEND_API_KEY or BREVO_API_KEY is set
    let emailResult = { sent: false, reason: 'already_registered_in_instance' };
    if (!exists || process.env.WELCOME_EMAIL_ALWAYS_SEND === 'true') {
      emailResult = await sendWelcomeEmail(normalizedEmail, { req });
    }

    res.status(200).json({ 
      success: true, 
      message: 'Lead registrado exitosamente en Vercel',
      email: normalizedEmail,
      welcomeEmailSent: Boolean(emailResult && emailResult.sent),
      welcomeEmailProvider: (emailResult && emailResult.provider) || null
    });
  } catch (err) {
    console.error('Error in Vercel register-lead serverless function:', err.message);
    res.status(500).json({ 
      error: 'Error interno en Vercel al registrar correo', 
      details: err.message 
    });
  }
};

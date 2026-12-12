const crypto = require('crypto');
const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses');
const nodemailer = require('nodemailer');
const env = require('../config/env');

let sesClient = null;
let smtpTransporter = null;

function getActiveProvider() {
  if (env.awsAccessKeyId && env.awsSecretAccessKey) {
    return 'amazon_ses';
  }
  if (env.smtpHost && env.smtpUser && env.smtpPass) {
    return 'smtp';
  }
  return 'simulation';
}

function getSesClient() {
  if (!sesClient) {
    sesClient = new SESClient({
      region: env.awsRegion,
      credentials: {
        accessKeyId: env.awsAccessKeyId,
        secretAccessKey: env.awsSecretAccessKey,
      },
    });
  }
  return sesClient;
}

function getSmtpTransporter() {
  if (!smtpTransporter) {
    smtpTransporter = nodemailer.createTransport({
      host: env.smtpHost,
      port: env.smtpPort,
      secure: env.smtpPort === 465,
      auth: {
        user: env.smtpUser,
        pass: env.smtpPass,
      },
    });
  }
  return smtpTransporter;
}

/**
 * Send email via Amazon SES, SMTP, or local dev simulation.
 */
async function sendEmail({ to, from, replyTo, subject, html, text, unsubscribeUrl }) {
  const provider = getActiveProvider();
  const sender = from || env.awsSesFromEmail;

  if (provider === 'amazon_ses') {
    const command = new SendEmailCommand({
      Source: sender,
      Destination: { ToAddresses: [to] },
      ReplyToAddresses: replyTo ? [replyTo] : [sender],
      Message: {
        Subject: { Data: subject, Charset: 'UTF-8' },
        Body: {
          Html: { Data: html, Charset: 'UTF-8' },
          ...(text ? { Text: { Data: text, Charset: 'UTF-8' } } : {}),
        },
      },
    });
    const result = await getSesClient().send(command);
    return {
      provider: 'amazon_ses',
      messageId: result.MessageId,
      simulated: false,
    };
  }

  if (provider === 'smtp') {
    const info = await getSmtpTransporter().sendMail({
      from: sender,
      to,
      replyTo: replyTo || sender,
      subject,
      html,
      text,
      headers: unsubscribeUrl
        ? {
            'List-Unsubscribe': `<${unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          }
        : undefined,
    });
    return {
      provider: 'smtp',
      messageId: info.messageId,
      simulated: false,
    };
  }

  // Simulation mode (safe local development without paid SES keys)
  const simId = `sim_${crypto.randomBytes(8).toString('hex')}`;
  return {
    provider: 'simulation',
    messageId: simId,
    simulated: true,
  };
}

module.exports = {
  getActiveProvider,
  sendEmail,
};

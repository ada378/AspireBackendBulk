const { parse } = require('csv-parse/sync');
const XLSX = require('xlsx');
const { Lead, Company, ImportLog, ConsentRecord, LeadList } = require('../models');
const { normalizeEmail, isValidEmail, sanitizeCsvCell } = require('../utils/security');
const { inferTimezone, recordConsentEvidence } = require('../services/complianceService');
const { recordAudit } = require('../middleware/auth');

async function getLeads(req, res) {
  try {
    const { search = '', country = '', industry = '', leadStatus = '', consentStatus = '' } = req.query;
    const all = await Lead.find({}, { sort: { createdAt: -1 } });

    const q = String(search).trim().toLowerCase();
    const filtered = all.filter((lead) => {
      if (country && String(lead.country || '').toLowerCase() !== String(country).toLowerCase()) return false;
      if (industry && String(lead.industry || '').toLowerCase() !== String(industry).toLowerCase()) return false;
      if (leadStatus && lead.leadStatus !== leadStatus) return false;
      if (consentStatus && lead.consentStatus !== consentStatus) return false;
      if (q) {
        const hay = `${lead.fullName} ${lead.normalizedEmail} ${lead.companyName} ${lead.country} ${lead.industry}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return res.json({ leads: filtered, total: filtered.length });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function createLead(req, res) {
  try {
    const email = normalizeEmail(req.body.email || req.body.normalizedEmail);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    const existing = await Lead.findOne({ normalizedEmail: email });
    if (existing) {
      return res.status(409).json({ error: 'A lead with this email already exists' });
    }

    const country = sanitizeCsvCell(req.body.country || 'USA');
    const consentStatus = ['unknown', 'granted', 'legitimate_interest', 'withdrawn'].includes(req.body.consentStatus)
      ? req.body.consentStatus
      : 'unknown';

    const lead = await Lead.create({
      fullName: sanitizeCsvCell(req.body.fullName || email.split('@')[0]),
      normalizedEmail: email,
      phone: sanitizeCsvCell(req.body.phone || ''),
      country,
      city: sanitizeCsvCell(req.body.city || ''),
      timezone: req.body.timezone || inferTimezone(country),
      companyName: sanitizeCsvCell(req.body.companyName || ''),
      website: sanitizeCsvCell(req.body.website || ''),
      industry: sanitizeCsvCell(req.body.industry || ''),
      serviceInterest: sanitizeCsvCell(req.body.serviceInterest || 'Web & App Development'),
      designation: sanitizeCsvCell(req.body.designation || ''),
      source: sanitizeCsvCell(req.body.source || 'manual'),
      consentStatus,
      leadStatus: req.body.leadStatus || 'new',
      tags: Array.isArray(req.body.tags) ? req.body.tags : [],
      dealValue: Number(req.body.dealValue) || 0,
    });

    if (consentStatus !== 'unknown') {
      await recordConsentEvidence({
        leadId: lead._id,
        normalizedEmail: email,
        source: lead.source,
        jurisdiction: country,
        evidenceReference: req.body.evidenceReference || 'manual_crm_entry',
        status: consentStatus,
      });
    }

    await recordAudit(req, 'lead.created', 'lead', lead._id, { email, country });
    return res.status(201).json({ lead });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function updateLead(req, res) {
  try {
    const existing = await Lead.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Lead not found' });

    const updates = {};
    const fields = [
      'fullName',
      'phone',
      'country',
      'city',
      'timezone',
      'companyName',
      'website',
      'industry',
      'serviceInterest',
      'designation',
      'leadStatus',
      'assignedTo',
      'tags',
      'dealValue',
    ];
    fields.forEach((f) => {
      if (req.body[f] !== undefined) {
        updates[f] = typeof req.body[f] === 'string' ? sanitizeCsvCell(req.body[f]) : req.body[f];
      }
    });

    if (req.body.consentStatus && req.body.consentStatus !== existing.consentStatus) {
      updates.consentStatus = req.body.consentStatus;
      if (['granted', 'legitimate_interest', 'withdrawn'].includes(req.body.consentStatus)) {
        await recordConsentEvidence({
          leadId: existing._id,
          normalizedEmail: existing.normalizedEmail,
          source: 'crm_update',
          jurisdiction: updates.country || existing.country,
          evidenceReference: req.body.evidenceReference || 'manual_status_change',
          status: req.body.consentStatus,
          withdrawalAt: req.body.consentStatus === 'withdrawn' ? new Date().toISOString() : null,
        });
      }
    }

    const lead = await Lead.findByIdAndUpdate(req.params.id, updates);
    return res.json({ lead });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function deleteLead(req, res) {
  try {
    const removed = await Lead.findByIdAndDelete(req.params.id);
    if (!removed) return res.status(404).json({ error: 'Lead not found' });
    await recordAudit(req, 'lead.deleted', 'lead', req.params.id, { email: removed.normalizedEmail });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getLeadConsent(req, res) {
  try {
    const records = await ConsentRecord.find({ leadId: String(req.params.id) }, { sort: { capturedAt: -1 } });
    return res.json({ records });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

function parseRowsFromUpload(file) {
  const ext = (file.originalname || '').split('.').pop().toLowerCase();
  if (ext === 'csv') {
    const raw = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
    return parse(raw, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true,
      relax_column_count: true,
    });
  }
  const workbook = XLSX.read(file.buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  return XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
}

/**
 * Derive a clean readable name from an email prefix (e.g. "john.doe@x.com" -> "John Doe").
 */
function nameFromEmail(email) {
  const local = String(email || '').split('@')[0] || 'Contact';
  return local
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/**
 * POST /api/leads/import
 * Supports CSV/XLSX upload, custom field mapping, multi-email cells (; or , separated),
 * UTF-8 BOM, undeliverable filtering, duplicate & invalid email detection, and formula sanitization.
 */
async function importLeads(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please upload a CSV or XLSX file' });
    }

    let mapping = {};
    if (req.body.mapping) {
      try {
        mapping = JSON.parse(req.body.mapping);
      } catch {
        mapping = {};
      }
    }

    const defaultConsent = ['unknown', 'granted', 'legitimate_interest'].includes(req.body.defaultConsent)
      ? req.body.defaultConsent
      : 'unknown';
    const skipUndeliverable = req.body.skipUndeliverable !== 'false';
    const listName = sanitizeCsvCell(req.body.listName || '');

    const rows = parseRowsFromUpload(req.file);
    let importedCount = 0;
    let duplicateCount = 0;
    let invalidCount = 0;
    let skippedUndeliverableCount = 0;
    const errors = [];
    const importedIds = [];

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const pick = (field, fallbacks = []) => {
        const mappedKey = mapping[field];
        if (mappedKey && row[mappedKey] !== undefined && row[mappedKey] !== '') return row[mappedKey];
        for (const key of [field, ...fallbacks]) {
          const foundKey = Object.keys(row).find((rk) => rk.toLowerCase().trim() === key.toLowerCase());
          if (foundKey && row[foundKey] !== undefined && row[foundKey] !== '') return row[foundKey];
        }
        return '';
      };

      const emailStatus = String(pick('emailStatus', ['Email Status', 'email_status']) || '').trim().toLowerCase();
      if (skipUndeliverable && emailStatus === 'undeliverable') {
        skippedUndeliverableCount += 1;
        continue;
      }

      const rawEmailCell = String(
        pick('email', ['Emails', 'Email', 'email_address', 'Work Email', 'E-mail']) || ''
      );
      const emailCandidates = rawEmailCell
        .split(/[;,\s]+/)
        .map((e) => normalizeEmail(e))
        .filter(Boolean);

      if (emailCandidates.length === 0) {
        invalidCount += 1;
        if (errors.length < 25) {
          errors.push({ row: i + 2, email: rawEmailCell, reason: 'No email found in row' });
        }
        continue;
      }

      const rawCountry = sanitizeCsvCell(
        pick('country', ['Country', 'Phone Country', 'Location', 'Nation']) || 'USA'
      );
      const country = rawCountry.toUpperCase() === 'US' ? 'USA' : rawCountry;
      const companyName = sanitizeCsvCell(
        pick('companyName', ['Business Name', 'Company', 'company', 'Organization'])
      );
      const industry = sanitizeCsvCell(pick('industry', ['Industry', 'Sector']));
      const website = sanitizeCsvCell(pick('website', ['Website', 'URL', 'Domain']));
      const city = sanitizeCsvCell(pick('city', ['City']));
      const phone = sanitizeCsvCell(String(pick('phone', ['Phone', 'Mobile', 'Phones']) || '').split(';')[0]);
      const designation = sanitizeCsvCell(pick('designation', ['Title', 'Role', 'Job Title']));
      const serviceInterest = sanitizeCsvCell(
        pick('serviceInterest', ['Service', 'Service Interest']) || 'Website Development & Digital Marketing'
      );
      const rawFullName = sanitizeCsvCell(
        pick('fullName', ['Full Name', 'Name', 'name', 'Contact Name'])
      );
      const rawConsent = String(pick('consentStatus', ['Consent', 'consent']) || '').trim().toLowerCase();
      const consentStatus = ['granted', 'legitimate_interest', 'unknown'].includes(rawConsent)
        ? rawConsent
        : defaultConsent;

      let companyId = null;
      if (companyName) {
        let comp = await Company.findOne({ name: companyName });
        if (!comp) {
          comp = await Company.create({
            name: companyName,
            country,
            industry,
            website,
          });
        }
        companyId = String(comp._id);
      }

      for (const email of emailCandidates) {
        if (!isValidEmail(email)) {
          invalidCount += 1;
          if (errors.length < 25) {
            errors.push({ row: i + 2, email, reason: 'Invalid email format' });
          }
          continue;
        }

        const existing = await Lead.findOne({ normalizedEmail: email });
        if (existing) {
          duplicateCount += 1;
          continue;
        }

        const fullName = rawFullName && emailCandidates.length === 1 ? rawFullName : nameFromEmail(email);

        const lead = await Lead.create({
          fullName,
          normalizedEmail: email,
          phone,
          country,
          city,
          timezone: inferTimezone(country),
          companyId,
          companyName,
          website,
          industry,
          serviceInterest,
          designation,
          source: `import:${req.file.originalname}`,
          consentStatus,
          leadStatus: 'new',
          tags: [country, emailStatus ? `status:${emailStatus}` : ''].filter(Boolean),
        });

        if (consentStatus !== 'unknown') {
          await recordConsentEvidence({
            leadId: lead._id,
            normalizedEmail: email,
            source: `import:${req.file.originalname}`,
            jurisdiction: country,
            evidenceReference: req.body.evidenceReference || `bulk_import_${Date.now()}`,
            status: consentStatus,
          });
        }

        importedIds.push(String(lead._id));
        importedCount += 1;
      }
    }

    let createdList = null;
    if (listName && importedIds.length > 0) {
      createdList = await LeadList.create({
        name: listName,
        description: `Imported from ${req.file.originalname}`,
        type: 'static',
        leadIds: importedIds,
      });
    }

    const importLog = await ImportLog.create({
      fileName: req.file.originalname,
      uploadedBy: req.user?.email || 'admin',
      totalRows: rows.length,
      importedCount,
      duplicateCount,
      invalidCount,
      errors,
      listId: createdList ? String(createdList._id) : null,
    });

    await recordAudit(req, 'leads.imported', 'import', importLog._id, {
      fileName: req.file.originalname,
      importedCount,
      duplicateCount,
      invalidCount,
      skippedUndeliverableCount,
    });

    return res.status(201).json({
      importLog: { ...importLog, skippedUndeliverableCount },
      list: createdList,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

module.exports = {
  getLeads,
  createLead,
  updateLead,
  deleteLead,
  getLeadConsent,
  importLeads,
};

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const DATA_DIR = path.resolve(__dirname, '../../data');
const DEV_DB_PATH = path.join(DATA_DIR, 'dev-db.json');

let useMongo = false;
const memoryCollections = {};
let saveTimer = null;

function setUseMongo(flag) {
  useMongo = Boolean(flag);
}

function isUsingMongo() {
  return useMongo;
}

function loadDevDb() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (fs.existsSync(DEV_DB_PATH)) {
    try {
      const raw = fs.readFileSync(DEV_DB_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      Object.keys(parsed).forEach((k) => {
        memoryCollections[k] = Array.isArray(parsed[k]) ? parsed[k] : [];
      });
    } catch {
      // ignore corrupt dev file and start fresh
    }
  }
}

function scheduleSave() {
  if (useMongo) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(DEV_DB_PATH, JSON.stringify(memoryCollections, null, 2), 'utf8');
    } catch (err) {
      console.error('Failed to persist dev-db.json:', err.message);
    }
  }, 100);
}

function flushDevDb() {
  if (useMongo) return;
  if (saveTimer) clearTimeout(saveTimer);
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(DEV_DB_PATH, JSON.stringify(memoryCollections, null, 2), 'utf8');
}

function generateId() {
  return crypto.randomBytes(12).toString('hex');
}

function matchesFilter(doc, filter = {}) {
  return Object.entries(filter).every(([key, val]) => {
    if (val === undefined) return true;
    if (key === '$or' && Array.isArray(val)) {
      return val.some((sub) => matchesFilter(doc, sub));
    }
    const docVal = doc[key];
    if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
      if ('$in' in val) {
        if (Array.isArray(docVal)) {
          return docVal.some((item) => val.$in.includes(item));
        }
        return val.$in.includes(docVal);
      }
      if ('$ne' in val) return docVal !== val.$ne;
      if ('$regex' in val) {
        const re = new RegExp(val.$regex, val.$options || '');
        return re.test(String(docVal || ''));
      }
    }
    if (Array.isArray(docVal) && !Array.isArray(val)) {
      return docVal.includes(val);
    }
    return String(docVal ?? '') === String(val ?? '');
  });
}

function applySort(items, sortObj) {
  if (!sortObj || typeof sortObj !== 'object') return items;
  const entries = Object.entries(sortObj);
  return [...items].sort((a, b) => {
    for (const [field, dir] of entries) {
      const av = a[field];
      const bv = b[field];
      if (av === bv) continue;
      if (av === undefined || av === null) return dir === -1 ? 1 : -1;
      if (bv === undefined || bv === null) return dir === -1 ? -1 : 1;
      if (av < bv) return dir === -1 ? 1 : -1;
      if (av > bv) return dir === -1 ? -1 : 1;
    }
    return 0;
  });
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function createMemoryModel(collectionName, defaults = {}) {
  if (!memoryCollections[collectionName]) {
    memoryCollections[collectionName] = [];
  }

  const getList = () => {
    if (!memoryCollections[collectionName]) {
      memoryCollections[collectionName] = [];
    }
    return memoryCollections[collectionName];
  };

  return {
    async find(filter = {}, options = {}) {
      let results = getList().filter((doc) => matchesFilter(doc, filter));
      if (options.sort) results = applySort(results, options.sort);
      if (options.skip) results = results.slice(options.skip);
      if (options.limit) results = results.slice(0, options.limit);
      return clone(results);
    },

    async findOne(filter = {}) {
      const found = getList().find((doc) => matchesFilter(doc, filter));
      return found ? clone(found) : null;
    },

    async findById(id) {
      if (!id) return null;
      const found = getList().find((doc) => String(doc._id) === String(id));
      return found ? clone(found) : null;
    },

    async create(data) {
      const now = new Date().toISOString();
      const doc = {
        ...clone(defaults),
        ...clone(data),
        _id: data._id ? String(data._id) : generateId(),
        createdAt: data.createdAt || now,
        updatedAt: data.updatedAt || now,
      };
      getList().push(doc);
      scheduleSave();
      return clone(doc);
    },

    async insertMany(items) {
      const created = [];
      for (const item of items) {
        created.push(await this.create(item));
      }
      return created;
    },

    async findByIdAndUpdate(id, update = {}) {
      const list = getList();
      const idx = list.findIndex((doc) => String(doc._id) === String(id));
      if (idx === -1) return null;
      const current = list[idx];
      const next = { ...current };
      if (update.$set) {
        Object.assign(next, clone(update.$set));
      }
      if (update.$inc) {
        Object.entries(update.$inc).forEach(([k, v]) => {
          next[k] = (Number(next[k]) || 0) + Number(v);
        });
      }
      if (update.$push) {
        Object.entries(update.$push).forEach(([k, v]) => {
          if (!Array.isArray(next[k])) next[k] = [];
          next[k].push(clone(v));
        });
      }
      const directKeys = Object.keys(update).filter((k) => !k.startsWith('$'));
      for (const k of directKeys) {
        next[k] = clone(update[k]);
      }
      next.updatedAt = new Date().toISOString();
      list[idx] = next;
      scheduleSave();
      return clone(next);
    },

    async updateMany(filter = {}, update = {}) {
      const list = getList();
      let modifiedCount = 0;
      for (let i = 0; i < list.length; i += 1) {
        if (matchesFilter(list[i], filter)) {
          await this.findByIdAndUpdate(list[i]._id, update);
          modifiedCount += 1;
        }
      }
      return { modifiedCount };
    },

    async deleteOne(filter = {}) {
      const list = getList();
      const idx = list.findIndex((doc) => matchesFilter(doc, filter));
      if (idx === -1) return { deletedCount: 0 };
      list.splice(idx, 1);
      scheduleSave();
      return { deletedCount: 1 };
    },

    async findByIdAndDelete(id) {
      const list = getList();
      const idx = list.findIndex((doc) => String(doc._id) === String(id));
      if (idx === -1) return null;
      const [removed] = list.splice(idx, 1);
      scheduleSave();
      return clone(removed);
    },

    async countDocuments(filter = {}) {
      return getList().filter((doc) => matchesFilter(doc, filter)).length;
    },
  };
}

function createModel(name, collectionName, schema, defaults = {}) {
  const mongoModel = mongoose.models[name] || mongoose.model(name, schema, collectionName);
  const memModel = createMemoryModel(collectionName, defaults);

  return {
    async find(filter = {}, options = {}) {
      if (!useMongo) return memModel.find(filter, options);
      let q = mongoModel.find(filter);
      if (options.sort) q = q.sort(options.sort);
      if (options.skip) q = q.skip(options.skip);
      if (options.limit) q = q.limit(options.limit);
      return q.lean();
    },
    async findOne(filter = {}) {
      if (!useMongo) return memModel.findOne(filter);
      return mongoModel.findOne(filter).lean();
    },
    async findById(id) {
      if (!useMongo) return memModel.findById(id);
      if (!mongoose.Types.ObjectId.isValid(id)) return null;
      return mongoModel.findById(id).lean();
    },
    async create(data) {
      if (!useMongo) return memModel.create(data);
      const doc = await mongoModel.create(data);
      return doc.toObject();
    },
    async insertMany(items) {
      if (!useMongo) return memModel.insertMany(items);
      const docs = await mongoModel.insertMany(items, { ordered: false });
      return docs.map((d) => d.toObject());
    },
    async findByIdAndUpdate(id, update = {}) {
      if (!useMongo) return memModel.findByIdAndUpdate(id, update);
      if (!mongoose.Types.ObjectId.isValid(id)) return null;
      return mongoModel.findByIdAndUpdate(id, update, { new: true }).lean();
    },
    async updateMany(filter = {}, update = {}) {
      if (!useMongo) return memModel.updateMany(filter, update);
      return mongoModel.updateMany(filter, update);
    },
    async deleteOne(filter = {}) {
      if (!useMongo) return memModel.deleteOne(filter);
      return mongoModel.deleteOne(filter);
    },
    async findByIdAndDelete(id) {
      if (!useMongo) return memModel.findByIdAndDelete(id);
      if (!mongoose.Types.ObjectId.isValid(id)) return null;
      return mongoModel.findByIdAndDelete(id).lean();
    },
    async countDocuments(filter = {}) {
      if (!useMongo) return memModel.countDocuments(filter);
      return mongoModel.countDocuments(filter);
    },
  };
}

module.exports = {
  loadDevDb,
  flushDevDb,
  setUseMongo,
  isUsingMongo,
  createModel,
};

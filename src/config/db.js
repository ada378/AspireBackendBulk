const mongoose = require('mongoose');
const env = require('./env');
const { loadDevDb, setUseMongo } = require('../models/store');

async function connectDatabase() {
  if (env.mongoUri) {
    try {
      await mongoose.connect(env.mongoUri, {
        serverSelectionTimeoutMS: 5000,
      });
      setUseMongo(true);
      console.log('Connected to MongoDB');
      return { mode: 'mongodb' };
    } catch (err) {
      console.warn('MongoDB connection failed, falling back to local dev store:', err.message);
    }
  }

  loadDevDb();
  setUseMongo(false);
  console.log('Using local JSON dev datastore (configure MONGODB_URI in backend/.env for MongoDB Atlas)');
  return { mode: 'local-dev' };
}

module.exports = { connectDatabase };

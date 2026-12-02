const { MongoClient } = require('mongodb');

function createMongo(config) {
  return new MongoClient(config.MONGODB_URL, {
    serverSelectionTimeoutMS: 3000,
    connectTimeoutMS: 3000,
    socketTimeoutMS: 3000,
  });
}

function checkResults(client, config) {
  return client.db(config.MONGODB_DB).collection('check_results');
}

async function ensureCheckIndexes(collection) {
  await collection.createIndex(
    { monitorId: 1, scheduledAt: -1, checkId: -1 },
    { name: 'monitor_check_history' },
  );
  await collection.createIndex(
    { checkId: 1 },
    { name: 'check_id_unique', unique: true },
  );
  await collection.createIndex(
    { checkedAt: 1 },
    { name: 'check_retention', expireAfterSeconds: 30 * 24 * 60 * 60 },
  );
}

module.exports = { createMongo, checkResults, ensureCheckIndexes };

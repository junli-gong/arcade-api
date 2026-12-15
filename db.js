export async function ensureIndexes(db) {
  await Promise.all([
    db.collection('users').createIndex({ email: 1 }, { unique: true }),
    db.collection('users').createIndex({ usernameKey: 1 }, { unique: true }),
    db.collection('users').createIndex({ githubId: 1 }, { unique: true, sparse: true }),
    db.collection('sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection('games').createIndex({ 'players.id': 1, updatedAt: -1 }),
    db.collection('games').createIndex({ status: 1, updatedAt: -1 }),
    db.collection('diceGames').createIndex({ status: 1, updatedAt: -1 }),
    db.collection('diceGames').createIndex({ 'players.userId': 1, updatedAt: -1 }),
    db.collection('diceGames').createIndex({ winnerId: 1 })
  ]);
}

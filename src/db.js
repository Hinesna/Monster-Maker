import mongoose from 'mongoose';

// Reuse one connection across warm Netlify function invocations.
const cache = (globalThis.__monsterMakerDb ??= { promise: null });

export async function connectDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI environment variable is not set.');

  if (mongoose.connection.readyState === 1) return mongoose;

  cache.promise ??= mongoose
    .connect(uri, { serverSelectionTimeoutMS: 8000, maxPoolSize: 5 })
    .catch((err) => {
      cache.promise = null; // allow a retry on the next request
      throw err;
    });

  await cache.promise;
  return mongoose;
}

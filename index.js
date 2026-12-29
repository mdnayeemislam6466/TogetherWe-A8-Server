import express from "express";
import cors from "cors";
import { MongoClient, ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";

const CLIENT = process.env.CLIENT_URL;
const db = new MongoClient(process.env.MONGODB_URI).db("shohojogi");
const events = db.collection("events"), joins = db.collection("joins");
await joins.createIndex({ eventId: 1, email: 1 }, { unique: true });
const JWKS = createRemoteJWKSet(new URL(`${CLIENT}/api/auth/jwks`));
const app = express();
app.use(cors({ origin: CLIENT }), express.json());

const fail = (res, code, message) => res.status(code).json({ message });
const auth = async (req, res, next) => {
  try {
    const { payload } = await jwtVerify(req.headers.authorization?.split(" ")[1], JWKS, { issuer: CLIENT, audience: CLIENT });
    req.user = payload; next();
  } catch { fail(res, 401, "Please log in again"); }
};
const validId = (req, res, next) => ObjectId.isValid(req.params.id) ? next() : fail(res, 404, "Event not found");
const clean = (b = {}) => {
  const e = {};
  for (const k of ["title","description","type","image","location"]) {
    if (typeof b[k] !== "string" || !b[k].trim()) return null;
    e[k] = b[k].trim();
  }
  e.date = new Date(b.date);
  return e.date > new Date() && /^https?:\/\//.test(e.image) ? e : null;
};
const bad = "Fill every field, use a valid image URL and a future date";

app.get("/", (req, res) => res.send("Shohojogi API running"));
app.get("/events", async (req, res) => {
  const limit = Math.max(0, parseInt(req.query.limit) || 0);
  res.json(await events.find({ date: { $gt: new Date() } }).sort({ date: 1 }).limit(limit).toArray());
});
app.get("/events/:id", validId, async (req, res) => {
  const e = await events.findOne({ _id: new ObjectId(req.params.id) });
  e ? res.json(e) : fail(res, 404, "Event not found");
});
app.get("/my-events", auth, async (req, res) => res.json(await events.find({ email: req.user.email }).sort({ date: 1 }).toArray()));
app.post("/events", auth, async (req, res) => {
  const e = clean(req.body);
  if (!e) return fail(res, 400, bad);
  res.status(201).json(await events.insertOne({ ...e, email: req.user.email, name: req.user.name }));
});
app.put("/events/:id", auth, validId, async (req, res) => {
  const e = clean(req.body);
  if (!e) return fail(res, 400, bad);
  const r = await events.updateOne({ _id: new ObjectId(req.params.id), email: req.user.email }, { $set: e });
  r.matchedCount ? res.json(r) : fail(res, 403, "You can only update your own events");
});
app.delete("/events/:id", auth, validId, async (req, res) => {
  const _id = new ObjectId(req.params.id);
  const r = await events.deleteOne({ _id, email: req.user.email });
  if (!r.deletedCount) return fail(res, 403, "You can only delete your own events");
  await joins.deleteMany({ eventId: _id });
  res.json(r);
});
app.post("/events/:id/join", auth, validId, async (req, res) => {
  const event = await events.findOne({ _id: new ObjectId(req.params.id), date: { $gt: new Date() } });
  if (!event) return fail(res, 404, "This event is not open for joining");
  try {
    res.status(201).json(await joins.insertOne({ eventId: event._id, email: req.user.email, name: req.user.name, joinedAt: new Date() }));
  } catch (x) {
    if (x.code !== 11000) throw x;
    fail(res, 409, "You already joined this event");
  }
});
app.get("/joined", auth, async (req, res) => res.json(await joins.aggregate([
  { $match: { email: req.user.email } },
  { $lookup: { from: "events", localField: "eventId", foreignField: "_id", as: "e" } },
  { $unwind: "$e" }, { $replaceRoot: { newRoot: "$e" } }, { $sort: { date: 1 } },
]).toArray()));
app.use((err, req, res, next) => { console.error(err); fail(res, 500, "Something went wrong"); });
app.listen(process.env.PORT || 5000);

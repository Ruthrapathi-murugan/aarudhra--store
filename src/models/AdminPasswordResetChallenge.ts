import { Schema, model, models, type InferSchemaType, type Model, type Types } from "mongoose";

const AdminPasswordResetChallengeSchema = new Schema({
  adminId: { type: Schema.Types.ObjectId, ref: "AdminUser", required: true },
  otpHash: { type: String, required: true },
  attemptCount: { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 5 },
  expiresAt: { type: Date, required: true },
  resendAfter: { type: Date, required: true },
  processingAt: Date,
  consumedAt: Date,
  invalidatedAt: Date,
  ip: String,
  createdAt: { type: Date, default: () => new Date() },
});
AdminPasswordResetChallengeSchema.index({ adminId: 1, createdAt: -1 });
AdminPasswordResetChallengeSchema.index({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

export type AdminPasswordResetChallengeDoc = InferSchemaType<typeof AdminPasswordResetChallengeSchema> & { _id: Types.ObjectId };
export const AdminPasswordResetChallenge: Model<AdminPasswordResetChallengeDoc> =
  (models.AdminPasswordResetChallenge as Model<AdminPasswordResetChallengeDoc>) ||
  model<AdminPasswordResetChallengeDoc>("AdminPasswordResetChallenge", AdminPasswordResetChallengeSchema);

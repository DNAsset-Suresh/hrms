import { Schema, model } from 'mongoose';
import { ObjectId, opts } from './common.js';

const workLocationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    address: { type: String, required: true, trim: true, maxlength: 400 },
    latitude: { type: Number, required: true, min: -90, max: 90 },
    longitude: { type: Number, required: true, min: -180, max: 180 },
    radiusMeters: { type: Number, required: true, default: 150, min: 10, max: 50000 },
    active: { type: Boolean, default: true },
    createdBy: { type: ObjectId, ref: 'User' },
    updatedBy: { type: ObjectId, ref: 'User' },
  },
  opts,
);

workLocationSchema.index({ name: 1 }, { unique: true });
workLocationSchema.index({ active: 1, name: 1 });

export const WorkLocation = model('WorkLocation', workLocationSchema);

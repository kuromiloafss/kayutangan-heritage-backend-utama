import type { RequestHandler } from 'express';
import { ok } from '../utils/response';
import { input } from '../middleware/validate';
import * as schemas from '../validators/schemas';
import * as routingService from '../services/routingService';

// GET /api/routing?mode=jalan|kendaraan&titik=lat,lng;lat,lng[;...]
export const cariRute: RequestHandler = async (req, res) => {
  const { mode, titik } = input(req, 'query', schemas.routingQuery);
  return ok(res, await routingService.cariRute(titik, mode));
};

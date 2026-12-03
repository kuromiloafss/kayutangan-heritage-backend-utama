import express from 'express';
import type { Router } from 'express';
import type { Limiters } from '../middleware/rateLimit';
import authRoutes from './authRoutes';
import publicRoutes from './publicRoutes';
import adminRoutes from './adminRoutes';

/** Router utama yang dipasang di /api. */
export default function apiRoutes(limiters: Limiters): Router {
  const router = express.Router();
  router.use(authRoutes(limiters));
  router.use('/admin', adminRoutes(limiters));
  router.use(publicRoutes(limiters));
  return router;
}

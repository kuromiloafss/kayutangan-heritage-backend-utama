import express from 'express';
import type { Router } from 'express';
import type { Limiters } from '../middleware/rateLimit';
import validate from '../middleware/validate';
import { authenticate } from '../middleware/auth';
import * as schemas from '../validators/schemas';
import * as authController from '../controllers/authController';
import * as userController from '../controllers/userController';

/** /api/auth/* dan /api/users/me* */
export default function authRoutes(limiters: Limiters): Router {
  const router = express.Router();

  router.post('/auth/register', limiters.register, validate({ body: schemas.register }), authController.register);
  router.post('/auth/login', limiters.login, validate({ body: schemas.login }), authController.login);
  router.get('/auth/me', authenticate, authController.me);

  router.get('/users/me', authenticate, userController.getMe);
  router.put('/users/me', authenticate, validate({ body: schemas.updateProfil }), userController.updateMe);
  router.put(
    '/users/me/kata-sandi',
    authenticate,
    limiters.login,
    validate({ body: schemas.gantiKataSandi }),
    userController.changePassword,
  );

  return router;
}

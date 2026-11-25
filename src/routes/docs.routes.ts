import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { buildOpenApiSpec } from '../docs/openapi';
import { ENV } from '../config/env';

const router = Router();
const spec = buildOpenApiSpec(ENV.API_PUBLIC_URL);

router.get('/openapi.json', (_req, res) => {
  res.json(spec);
});

// swagger-ui-express v5 serves its init script as a file, so the global helmet CSP works as-is.
router.use(
  '/',
  swaggerUi.serve,
  swaggerUi.setup(spec, { customSiteTitle: 'OralCare Order API' })
);

export default router;

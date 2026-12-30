import { Router } from 'express';
import { requireInput } from '../errors.js';
import { getEpisode } from '../domain/projectScanner.js';
import type { Runner } from '../agents/runner.js';
import {
  aiPolishPickupPrompt,
  createPickupDraft,
  deletePickup,
  estimatePickup,
  listPickups,
  recoverPickup,
  startPickupGeneration,
  updatePickupItem,
} from '../domain/pickupStore.js';

export function pickupRoutes(runner?: Runner) {
  const router = Router();
  const base = '/:projectId/seasons/:seasonId/episodes/:episodeId/pickups' as const;

  router.get(base, (req, res) => {
    const { projectId, seasonId, episodeId } = req.params;
    const ep = getEpisode(projectId, seasonId, episodeId);
    res.json({ ok: true, data: listPickups(projectId, ep.root, ep.episodeDir) });
  });

  router.post(base + '/draft', (req, res, next) => {
    const { projectId, seasonId, episodeId } = req.params;
    const ep = getEpisode(projectId, seasonId, episodeId);
    createPickupDraft(ep, req.body ?? {})
      .then((data) => res.json({ ok: true, data }))
      .catch(next);
  });

  router.patch(base + '/:pickupId', (req, res, next) => {
    const { projectId, seasonId, episodeId, pickupId } = req.params;
    const ep = getEpisode(projectId, seasonId, episodeId);
    updatePickupItem(ep, pickupId, req.body ?? {})
      .then((data) => res.json({ ok: true, data }))
      .catch(next);
  });

  router.post(base + '/:pickupId/ai-polish', (req, res, next) => {
    const { projectId, seasonId, episodeId, pickupId } = req.params;
    const ep = getEpisode(projectId, seasonId, episodeId);
    const { instruction } = req.body ?? {};
    requireInput(instruction === undefined || typeof instruction === 'string');
    aiPolishPickupPrompt(ep, pickupId, instruction)
      .then((data) => res.json({ ok: true, data }))
      .catch(next);
  });

  router.post(base + '/:pickupId/estimate', (req, res, next) => {
    const { projectId, seasonId, episodeId, pickupId } = req.params;
    const ep = getEpisode(projectId, seasonId, episodeId);
    const { resolution, seed } = req.body ?? {};
    estimatePickup(ep, pickupId, resolution, seed)
      .then((data) => res.json({ ok: true, data }))
      .catch(next);
  });

  router.post(base + '/:pickupId/generate', (req, res, next) => {
    const { projectId, seasonId, episodeId, pickupId } = req.params;
    const ep = getEpisode(projectId, seasonId, episodeId);
    const { resolution, seed, dryRunOnly } = req.body ?? {};
    startPickupGeneration(ep, pickupId, { resolution, seed, dryRunOnly: Boolean(dryRunOnly), runner })
      .then((data) => res.json({ ok: true, data }))
      .catch(next);
  });

  router.post(base + '/:pickupId/recover', (req, res, next) => {
    const { projectId, seasonId, episodeId, pickupId } = req.params;
    const ep = getEpisode(projectId, seasonId, episodeId);
    recoverPickup(ep, pickupId)
      .then((data) => res.json({ ok: true, data }))
      .catch(next);
  });

  router.delete(base + '/:pickupId', (req, res, next) => {
    const { projectId, seasonId, episodeId, pickupId } = req.params;
    const ep = getEpisode(projectId, seasonId, episodeId);
    deletePickup(ep, pickupId)
      .then((data) => res.json({ ok: true, data }))
      .catch(next);
  });

  return router;
}

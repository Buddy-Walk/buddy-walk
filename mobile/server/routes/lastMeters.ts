import express, { Application } from "express";
import { canRunLocalLastMeters, getServiceRouting } from "../config/serverMode";
import { LastMetersController } from "../controllers/lastMetersController";
import { mountLastMetersProxy } from "../middleware/upstreamProxy";
import { postOnLastMetersPaths } from "../config/lastMetersPaths";
import { deployedCommit, LAST_METERS_PIPELINE_VERSION } from "../utils/lastMetersReplay";

const route = express.Router();

// What is live here, for the team's deploy check. It creates no Trial and calls no provider.
route.get("/last-meters/review-status", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    version: LAST_METERS_PIPELINE_VERSION,
    deployedCommit: deployedCommit(),
    enabled: canRunLocalLastMeters(),
  });
});

/**
 * Serves Last Meters here or through buddywalk.app. Street View must run
 * here when the keys exist, so routing only proxies it when they don't.
 */
export function mountLastMeters(app: Application): void {
  if (getServiceRouting().lastMeters === "proxy") {
    mountLastMetersProxy(app);
    return;
  }
  const lastMetersController = new LastMetersController();
  postOnLastMetersPaths(app, (req, res, requestPath) => {
    void lastMetersController.lastMetersRequest(req, res, requestPath);
  });
}

export default route;

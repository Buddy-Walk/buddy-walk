import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { DeviceMotion, Magnetometer } from "expo-sensors";
import { createCompassSelfCheckRecorder, type CompassSelfCheckRecorder } from "../utils/compassSelfCheck";

/** 20 Hz. Android delivers less often without the HIGH_SAMPLING_RATE_SENSORS permission. */
const SENSOR_INTERVAL_MS = 50;

/** One recorder for the screen's lifetime; null on web, where the app reads no compass. */
export function useCompassSelfCheckRecorder(): CompassSelfCheckRecorder | null {
  const recorder = useRef<CompassSelfCheckRecorder | null | undefined>(undefined);
  if (recorder.current === undefined) {
    recorder.current =
      Platform.OS === "ios" || Platform.OS === "android" ? createCompassSelfCheckRecorder(Platform.OS) : null;
  }
  return recorder.current;
}

/**
 * Feeds the recorder from the magnetometer and device motion only while
 * `active` (the Last Meters camera is open), and stops both when it closes.
 * Each opening starts a new baseline.
 */
export function useCompassSelfCheckSensors(recorder: CompassSelfCheckRecorder | null, active: boolean): void {
  useEffect(() => {
    if (!recorder || !active) return undefined;
    recorder.resetSensors();
    const subscriptions: { remove(): void }[] = [];
    const subscribe = (start: () => { remove(): void }) => {
      try {
        subscriptions.push(start());
      } catch (e) {
        // The self-check then records what it is missing; capture is unaffected.
        console.warn("Compass self-check sensor unavailable:", e);
      }
    };
    subscribe(() => {
      Magnetometer.setUpdateInterval(SENSOR_INTERVAL_MS);
      return Magnetometer.addListener(field => recorder.addMagneticField(field, Date.now()));
    });
    subscribe(() => {
      DeviceMotion.setUpdateInterval(SENSOR_INTERVAL_MS);
      return DeviceMotion.addListener(motion => recorder.addDeviceMotion(motion, Date.now()));
    });
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [recorder, active]);
}

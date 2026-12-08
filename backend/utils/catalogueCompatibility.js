import { identityKey } from "./catalogueIdentity.js";

// Each role is directional. A match of these fields is a technical check,
// not an official compatibility promise. A claim still needs exact model evidence.
const equal = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const atLeast = (a, b) => typeof a === "number" && typeof b === "number" ? a >= b : null;
const supports = (a, b) => Array.isArray(a) ? a.some(item => equal(item, b)) : equal(a, b);
const overlap = (a, b) => (Array.isArray(b) ? b : [b]).some(item => supports(a, item));
const rules = {
  "nvr-camera": [["supportedCameraMP", "resolutionMP", atLeast], ["cameraProtocols", "streamProtocol", supports], ["incomingMbps", "streamMbps", atLeast]],
  "dvr-camera": [["cameraStandards", "videoStandard", supports], ["supportedCameraMP", "resolutionMP", atLeast]],
  "poe-camera": [["perPortWatts", "cameraWatts", atLeast], ["poeWatts", "cameraWatts", atLeast], ["poeStandard", "poeStandard", overlap], ["uplinkGbps", "streamGbps", atLeast]],
  "nvr-hdd": [["storageInterface", "storageInterface", equal], ["maxStorageTB", "hddCapacityTB", atLeast], ["driveFormFactors", "formFactor", supports]],
  "router-access-point": [["lanProtocols", "lanProtocols", overlap], ["lanGbps", "uplinkGbps", atLeast]],
  "switch-sfp": [["sfpFormFactors", "sfpFormFactor", supports], ["sfpSpeeds", "linkGbps", supports]],
  "motherboard-cpu": [["socket", "socket", equal], ["cpuGenerations", "cpuGeneration", supports]],
  "motherboard-ram": [["memoryType", "memoryType", equal], ["memoryFormFactor", "memoryFormFactor", equal], ["maxModuleGB", "ramGB", atLeast]],
  "laptop-ram": [["memoryType", "memoryType", equal], ["memoryFormFactor", "memoryFormFactor", equal], ["maxModuleGB", "ramGB", atLeast]],
  "access-lock": [["lockVoltage", "voltage", equal], ["lockInterface", "controlInterface", equal], ["lockCurrentA", "currentA", atLeast]],
  "intercom-station": [["stationProtocols", "stationProtocol", supports], ["stationBus", "stationBus", equal]],
  "power-device": [["voltage", "voltage", equal], ["currentA", "currentA", atLeast], ["connector", "connector", equal], ["polarity", "polarity", equal]],
  "component-replacement": [["componentType", "componentType", equal], ["packageType", "packageType", equal], ["electricalSignature", "electricalSignature", equal]],
};

export const compatibilityRelations = Object.keys(rules);

export function evaluateCompatibility(relation, first, second) {
  if (!Object.hasOwn(rules, relation)) return null;
  const present = value => typeof value === "number" && Number.isFinite(value) || typeof value === "string" && Boolean(value.trim())
    || Array.isArray(value) && value.length > 0;
  const checks = rules[relation].map(([left, right, compare]) => {
    const a = first.facts[left]?.value;
    const b = second.facts[right]?.value;
    const result = present(a) && present(b) ? compare(a, b) : null;
    return { field: left, targetField: right, status: result === null ? "unknown" : result ? "match" : "mismatch" };
  });
  const target = identityKey(second.model);
  const links = first.facts.compatibleWith?.value;
  const linked = target && Array.isArray(links) && links.some(model => identityKey(model) === target);
  const status = checks.some(check => check.status === "mismatch") ? "incompatible"
    : linked && checks.every(check => check.status === "match") ? "verified" : "insufficientEvidence";
  return { relation, status, checks };
}

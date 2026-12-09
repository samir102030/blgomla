// The caller supplies bound, reviewed facts for each specific hardware revision.
// Missing or disputed values never participate in a supported conclusion.
function value(offer, key) {
  const fact = offer?.facts?.[key];
  return offer?.model && fact?.status === "verified" && fact.source ? fact.value : undefined;
}

const eq = (a, b) => a === b;
const supports = (a, b) => Array.isArray(a) && a.includes(b);
const atLeast = (a, b) => Number.isFinite(a) && Number.isFinite(b) && a >= b;
const rules = {
  "camera-nvr": [["technologies", "technology", supports], ["protocols", "protocol", supports],
    ["maxResolutionMP", "resolutionMP", atLeast], ["availableChannels", "channelsRequired", atLeast],
    ["availableIncomingMbps", "incomingMbps", atLeast], ["recordingModes", "recordingMode", supports]],
  "camera-dvr": [["technologies", "technology", supports], ["signalStandards", "signalStandard", supports],
    ["maxResolutionMP", "resolutionMP", atLeast], ["availableChannels", "channelsRequired", atLeast],
    ["recordingModes", "recordingMode", supports]],
  "camera-poe": [["poeStandards", "poeStandard", supports], ["poePorts", "devices", atLeast],
    ["perPortWatts", "requiredPerPortWatts", atLeast], ["poeWatts", "requiredTotalWatts", atLeast]],
  "recorder-storage": [["interfaces", "interface", supports], ["maxDiskCapacityTB", "capacityTB", atLeast],
    ["formFactors", "formFactor", supports], ["supportedWorkloads", "workload", supports]],
  "motherboard-cpu": [["socket", "socket", eq], ["supportedChipsets", "requiredChipset", supports],
    ["supportedCpuModels", "cpuModel", supports], ["installedBiosSequence", "minimumBiosSequence", atLeast]],
  "system-memory": [["memoryGeneration", "memoryGeneration", eq], ["memoryFormFactor", "memoryFormFactor", eq],
    ["maxMemoryModuleGB", "memoryModuleGB", atLeast], ["availableMemorySlots", "requiredMemorySlots", atLeast]],
  "controller-lock": [["outputVoltages", "voltage", supports], ["outputCurrentA", "currentA", atLeast],
    ["relayTypes", "relayType", supports], ["interfaces", "interface", supports]],
};

export function assessCompatibility(relation, receiver, target) {
  if (!Object.hasOwn(rules, relation)) return { status: "insufficient", missing: ["relationship"], conflicts: [] };
  const missing = [];
  const conflicts = [];
  let matches = 0;
  for (const [leftField, rightField, compare] of rules[relation]) {
    const a = value(receiver, leftField);
    const b = value(target, rightField);
    const pair = `${leftField}:${rightField}`;
    if (a === undefined || b === undefined) missing.push(pair);
    else if (!compare(a, b)) conflicts.push(pair);
    else ++matches;
  }
  const status = conflicts.length ? "incompatible"
    : missing.length ? matches ? "potential" : "insufficient" : "verified";
  return { status, missing, conflicts };
}

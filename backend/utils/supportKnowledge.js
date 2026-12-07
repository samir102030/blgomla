// Brief, attributed notes. Compatibility requires evidence for both models.
const notes = [
  {
    id: "onvif-conformance", source: "ONVIF Profiles", url: "https://www.onvif.org/profiles/",
    version: "1", keywords: /onvif|nvr|كاميرا.*توافق|توافق.*كاميرا/iu,
    finding: "Verify each model against the relevant ONVIF profile and its supported features. Profile support alone does not establish every optional feature or confirm a specific camera/recorder pairing.",
  },
  {
    id: "poe-power-budget", source: "Cisco · What is Power over Ethernet?", url: "https://www.cisco.com/c/en/us/solutions/enterprise-networks/what-is-power-over-ethernet-poe.html",
    version: "1", keywords: /poe|طاقة|بور|سويتش.*كاميرا|تشغيل.*كاميرات/iu,
    finding: "Confirm the power standard on the powered device and switch, per-port capability, and total switch power budget against the devices' documented maximum draws. A switch port count alone does not prove power compatibility.",
  },
];

export function supportKnowledge(query) {
  const text = typeof query === "string" ? query.slice(0, 200) : "";
  return notes.filter(note => note.keywords.test(text)).map(({ keywords, ...reference }) => reference);
}
export const supportKnowledgeTool = {
  spec: {
    name: "technical_references",
    description: "Read attributed guidance on supported technical topics. Cite a returned source and ask for device model or missing specifications when needed.",
    input_schema: { type:"object", properties:{ query:{ type:"string" } }, required:["query"] },
  },
  run: ({ query }) => supportKnowledge(query),
};

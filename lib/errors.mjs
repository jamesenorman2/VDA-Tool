// Same file in the Blast Tool and the VDA Tool: change both together.

// A "no" with a reason: the message is shown to the person as it is.
export class Refusal extends Error {
  constructor(status, reason, message) { super(message); this.status = status; this.reason = reason; }
}

// Someone else changed the private file between our reading it and writing it. Read it again and have another go.
export class Clash extends Error {}

/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** Set by src/middleware.ts before any page renders. */
    session: import('../../shared/server/session.mjs').Session;
  }
}

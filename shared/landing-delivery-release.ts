/**
 * @module shared/landing-delivery-release
 * Release metadata and version constants for landing page delivery.
 */
/** This reader is compiled into the executor; deployment variables cannot claim compatibility. */
export const LANDING_DELIVERY_READER = 2;

type PublicationEnvironment = { LANDING_DELIVERY_PUBLISHER?: string };

/** Compatibility release A keeps publication at v1 while installing the complete v2 reader. */
export function landingDeliveryProtocol(env: PublicationEnvironment): { reader: 2; publisher: 1 | 2 } {
  return { reader: LANDING_DELIVERY_READER, publisher: env.LANDING_DELIVERY_PUBLISHER === "2" ? 2 : 1 };
}

/** Gate new v2 publication only. Already published deliveries must remain executable. */
export function canPublishLandingDeliveryV2(env: PublicationEnvironment): boolean {
  return landingDeliveryProtocol(env).publisher === 2;
}

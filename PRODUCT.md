# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Delegated: TypeScript on Cloudflare Workers, browser-native file handling and private R2.

## Users

Desuwa account holders sharing a file, and anyone they give a link to.

## Product Purpose

Drop or choose a file and get a direct randomized URL on box.desuwa.moe. No recipient account required.

## Capabilities and Constraints

Authenticate uploaders with desuwa.moe. Expiry: 1 hour, 6 hours, 1 day by default, 3 days or 7 days. Never permanent. Reject reads at expiration and clean up stored objects.

## Product Principles

Keep the sharing path short. Make public access and the deadline clear. Keep original filenames out of URLs. Restore the original name on download with Content-Disposition, visible to anyone holding the link.

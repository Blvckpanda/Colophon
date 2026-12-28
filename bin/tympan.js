#!/usr/bin/env node
/**
 * tympan — legacy command alias for Colophon.
 *
 * Kept so existing scripts calling `tympan` continue to work through the
 * rename window. New work should call `colophon`. See docs/MIGRATION.md.
 */
import './colophon.js';

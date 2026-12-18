package com.ppeely.stickers.library

import android.content.Context
import android.net.Uri
import androidx.core.content.edit
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest

/**
 * Digests of the images in sticker files, so that a sticker WhatsApp saved more than once can be shown once.
 *
 * Only the image data counts. WhatsApp keeps the sticker pack and the emoji tags in the file's metadata, so the same sticker
 * taken from two packs gives two files that differ in content and size.
 * Digests are kept between runs, keyed by file name and stamped with the file's size and modification time, so each file is read once.
 */
class StickerDigests(private val context: Context) {
    private val preferences = context.getSharedPreferences("sticker_image_digests", Context.MODE_PRIVATE)

    /** Adds the digests already known, without reading any file. */
    fun addKnown(documents: List<LibraryDocument>): List<LibraryDocument> {
        val stored = preferences.all

        return documents.map { it.copy(digest = knownDigest(stored, it)) }
    }

    /** Adds every digest, reading the files that have none yet; a file that cannot be read stays without one. */
    fun addAll(documents: List<LibraryDocument>): List<LibraryDocument> {
        val stored = preferences.all
        val computed = mutableMapOf<String, String>()

        val result = documents.map { document ->
            val digest = knownDigest(stored, document)
                ?: digestOf(document.uri)?.also { computed[document.name] = stampOf(document) + it }

            // Saved along the way, so closing the app during a long first run does not lose the work done so far.
            if (computed.size >= SAVE_INTERVAL) {
                save(computed)
                computed.clear()
            }

            document.copy(digest = digest)
        }

        save(computed, removed = stored.keys - documents.map { it.name }.toSet())

        return result
    }

    private fun knownDigest(stored: Map<String, *>, document: LibraryDocument): String? {
        val stamp = stampOf(document)

        return (stored[document.name] as? String)?.takeIf { it.startsWith(stamp) }?.removePrefix(stamp)
    }

    private fun stampOf(document: LibraryDocument) = "${document.size}:${document.lastModified}:"

    private fun save(computed: Map<String, String>, removed: Set<String> = emptySet()) {
        if (computed.isEmpty() && removed.isEmpty()) {
            return
        }

        preferences.edit {
            removed.forEach(::remove)
            computed.forEach { (name, value) -> putString(name, value) }
        }
    }

    private fun digestOf(uri: Uri): String? {
        val bytes = try {
            context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
        } catch (_: IOException) {
            null
        } catch (_: RuntimeException) {
            // The documents provider reports a file that is gone, or a grant that has been revoked, with unchecked exceptions.
            null
        }

        return bytes?.let(::imageDigest)
    }

    private companion object {
        const val SAVE_INTERVAL = 200

        const val RIFF_HEADER_SIZE = 12
        const val CHUNK_HEADER_SIZE = 8

        /** The WebP chunks that hold image data: lossy, lossless, transparency, and animation frames with their timing. */
        val IMAGE_CHUNKS = setOf("VP8 ", "VP8L", "ALPH", "ANMF")

        /** SHA-256 of the image chunks of a WebP file, or of the whole file when it has none. */
        fun imageDigest(bytes: ByteArray): String {
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
            var offset = RIFF_HEADER_SIZE
            var hasImage = false

            while (offset + CHUNK_HEADER_SIZE <= bytes.size) {
                val type = String(bytes, offset, 4, Charsets.ISO_8859_1)
                val size = buffer.getInt(offset + 4).toUInt().toLong()
                val start = offset + CHUNK_HEADER_SIZE
                val end = minOf(bytes.size.toLong(), start + size).toInt()
                if (type in IMAGE_CHUNKS) {
                    // The header goes in too, so the boundaries between chunks count.
                    digest.update(bytes, offset, end - offset)
                    hasImage = true
                }

                // Chunks are aligned to even offsets.
                offset = end + (size and 1).toInt()
            }

            if (!hasImage) {
                digest.update(bytes)
            }

            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }
}

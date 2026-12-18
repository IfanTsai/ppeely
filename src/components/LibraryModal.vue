<script lang="ts">
// Sticker library: pick an existing sticker as source material for a new sticker.
// "My stickers" lists the stickers in all of this app's sticker packs; "Sent and received stickers" lists sticker files in WhatsApp's media directory (Android only, requires the user to grant access to that directory).
import type { LibrarySticker } from '../lib/native';

type Tab = 'mine' | 'received';

// Module state, kept for the whole app session, so that picking several stickers in a row reopens the library where it was left:
// the cached list shows at once and is refreshed in the background, instead of reading WhatsApp's sticker directory again before anything shows.
let receivedCache: LibrarySticker[] | null = null;
let lastTab: Tab = 'mine';
let lastScrollTop = 0;
// The months the user left open; null until the user first opens or closes one, and until then only the newest month not yet reviewed is open.
let lastOpenMonths: ReadonlySet<string> | null = null;
</script>

<script setup lang="ts">
import { Capacitor } from '@capacitor/core';
import { Directory } from '@capacitor/filesystem';
import { IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonLabel, IonSegment, IonSegmentButton, IonSpinner, IonTitle, IonToolbar, modalController } from '@ionic/vue';
import { arrowBack, checkmark, checkmarkCircle, checkmarkCircleOutline, chevronDown, chevronUp } from 'ionicons/icons';
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { usePacks } from '../composables/stores';
import { t } from '../i18n';
import { bytesToBlob } from '../lib/bytes';
import { readBytes, removeFile } from '../lib/fs';
import { loadLibraryMarks, saveLibraryMarks } from '../lib/libraryMarks';
import { StickerBridge } from '../lib/native';
import { packFilePath } from '../lib/packs';
import type { PickedFile } from '../lib/pickers';
import { buildMonths, type LibraryMarks, type StickerMonth } from '../lib/stickerMonths';
import StickerImage from './StickerImage.vue';

const packs = usePacks();
const tab = ref<Tab>(lastTab);
// null until the access status has been read.
const access = ref<{ available: boolean; granted: boolean } | null>(null);
// null until the first list of this session has been read.
const received = shallowRef<LibrarySticker[] | null>(receivedCache);
const marks = shallowRef<LibraryMarks>({ reviewed: {}, used: [] });
const months = computed(() => (received.value ? buildMonths(received.value, marks.value) : []));
const chosenMonths = shallowRef<ReadonlySet<string> | null>(lastOpenMonths);
const openMonths = computed<ReadonlySet<string>>(() => {
  if (chosenMonths.value) {
    return chosenMonths.value;
  }

  const first = months.value.find((month) => !isFullyReviewed(month));

  return new Set(first ? [first.key] : []);
});
// The language cannot change while the library is open.
const monthFormat = new Intl.DateTimeFormat(document.documentElement.lang, { year: 'numeric', month: 'long' });
const listFailed = ref(false);
const content = useTemplateRef<InstanceType<typeof IonContent>>('content');
// The directory is read at most once per opening; a failed read can be retried.
let listing = false;

const mine = computed(() => packs.value.flatMap((pack) => pack.stickers.map((sticker) => ({ pack, sticker }))));

onMounted(async () => {
  [access.value, marks.value] = await Promise.all([StickerBridge.getStickerLibraryStatus(), loadLibraryMarks()]);

  // The grid of the remembered tab only renders once the access status is known.
  await nextTick();
  const scroller: HTMLElement | undefined = await content.value?.$el.getScrollElement();
  if (scroller) {
    scroller.scrollTop = lastScrollTop;
  }
});

watch(tab, (current) => {
  lastTab = current;
});

watch([tab, () => access.value?.granted], ([currentTab, granted]) => {
  if (currentTab === 'received' && granted) {
    void listReceived();
  }
});

const finish = (picked: PickedFile) => modalController.dismiss(picked);

async function listReceived(): Promise<void> {
  if (listing) {
    return;
  }

  listing = true;
  listFailed.value = false;

  try {
    const { stickers } = await StickerBridge.listStickerLibrary();
    showReceived(stickers);
  } catch {
    // A failed background refresh keeps the cached list on screen; the failure is shown only when there is no list to show.
    listing = false;
    listFailed.value = true;

    return;
  }

  await hideNewCopies();
}

// Finding copies of a sticker means reading every file not seen before, so the list shows first and its copies disappear once that is done.
async function hideNewCopies(): Promise<void> {
  if (received.value?.every((sticker) => sticker.digest)) {
    return;
  }

  try {
    const { stickers } = await StickerBridge.listStickerLibrary({ computeDigests: true });
    showReceived(stickers);
  } catch {
    // The list stays as it is, with copies shown separately; the next opening tries again.
  }
}

function showReceived(stickers: LibrarySticker[]): void {
  received.value = stickers;
  receivedCache = stickers;
}

function toggleMonth(key: string): void {
  const next = new Set(openMonths.value);
  if (!next.delete(key)) {
    next.add(key);
  }

  setOpenMonths(next);
}

function setOpenMonths(next: ReadonlySet<string>): void {
  chosenMonths.value = next;
  lastOpenMonths = next;
}

function isFullyReviewed(month: StickerMonth): boolean {
  return month.marked && month.unreviewed === 0;
}

// Marking records the month's newest sticker, so stickers that arrive later show as new, and closes the month.
// While the user has not chosen which months are open, the next month not yet reviewed opens in its place.
async function toggleReviewed(month: StickerMonth): Promise<void> {
  const reviewed = { ...marks.value.reviewed };
  if (isFullyReviewed(month)) {
    delete reviewed[month.key];
  } else {
    reviewed[month.key] = month.newest;
    if (chosenMonths.value) {
      setOpenMonths(new Set([...chosenMonths.value].filter((key) => key !== month.key)));
    }
  }

  await updateMarks({ ...marks.value, reviewed });
}

async function updateMarks(next: LibraryMarks): Promise<void> {
  marks.value = next;
  await saveLibraryMarks(next);
}

function monthTitle(month: StickerMonth): string {
  return monthFormat.format(new Date(month.year, month.month - 1, 1));
}

function rememberScroll(event: CustomEvent<{ scrollTop: number }>): void {
  lastScrollTop = event.detail.scrollTop;
}

async function pickMine(packId: string, file: string): Promise<void> {
  const bytes = await readBytes(packFilePath(packId, file));
  await finish({ blob: bytesToBlob(bytes, 'image/webp'), name: file, type: 'image/webp' });
}

async function pickReceived(sticker: LibrarySticker): Promise<void> {
  const { path } = await StickerBridge.copyDocumentToCache({ uri: sticker.uri });

  try {
    const bytes = await readBytes(path, Directory.Cache);
    if (!marks.value.used.includes(sticker.name)) {
      await updateMarks({ ...marks.value, used: [...marks.value.used, sticker.name] });
    }

    await finish({ blob: bytesToBlob(bytes, 'image/webp'), name: sticker.name, type: 'image/webp' });
  } finally {
    await removeFile(path, Directory.Cache);
  }
}

async function requestAccess(): Promise<void> {
  const { granted } = await StickerBridge.requestStickerLibraryAccess();
  access.value = { available: true, granted };
}
</script>

<template>
  <ion-header data-testid="library-screen">
    <ion-toolbar>
      <ion-buttons slot="start">
        <ion-button data-testid="library-back" :aria-label="t.cancel" @click="modalController.dismiss()">
          <ion-icon slot="icon-only" :icon="arrowBack" />
        </ion-button>
      </ion-buttons>
      <ion-title>{{ t.libraryTitle }}</ion-title>
    </ion-toolbar>
    <ion-toolbar>
      <ion-segment :value="tab" @ion-change="tab = $event.detail.value as Tab">
        <ion-segment-button value="mine" data-testid="library-tab-mine">
          <ion-label>{{ t.libraryMine }}</ion-label>
        </ion-segment-button>
        <ion-segment-button value="received" data-testid="library-tab-received">
          <ion-label>{{ t.libraryReceived }}</ion-label>
        </ion-segment-button>
      </ion-segment>
    </ion-toolbar>
  </ion-header>
  <ion-content ref="content" class="ion-padding" :scroll-events="true" @ion-scroll="rememberScroll">
    <template v-if="tab === 'mine'">
      <div v-if="mine.length === 0" class="empty">{{ t.libraryEmpty }}</div>
      <div class="slot-grid">
        <button v-for="item in mine" :key="`${item.pack.id}/${item.sticker.file}`" class="slot checker" data-testid="library-sticker" @click="pickMine(item.pack.id, item.sticker.file)">
          <StickerImage :pack-id="item.pack.id" :file="item.sticker.file" :version="item.pack.imageDataVersion" />
        </button>
      </div>
    </template>
    <template v-else>
      <div v-if="!access" class="empty">
        <ion-spinner :aria-label="t.loading" />
      </div>
      <div v-else-if="!access.available" class="empty">{{ t.libraryUnavailable }}</div>
      <div v-else-if="!access.granted" class="empty" data-testid="library-need-access">
        {{ t.libraryNeedAccess }}
        <ion-button class="ion-margin-top" data-testid="library-allow" @click="requestAccess()">{{ t.allowAccess }}</ion-button>
      </div>
      <template v-else>
        <p class="note">{{ t.libraryPrivacy }}</p>
        <div v-if="received === null && listFailed" class="empty" data-testid="library-list-failed">
          {{ t.libraryLoadFailed }}
          <ion-button class="ion-margin-top" fill="outline" @click="listReceived()">{{ t.retry }}</ion-button>
        </div>
        <div v-else-if="received === null" class="empty" data-testid="library-loading">
          <ion-spinner :aria-label="t.loading" />
        </div>
        <div v-else-if="months.length === 0" class="empty">{{ t.libraryEmpty }}</div>
        <template v-else>
          <p class="note">{{ t.libraryReviewHint }}</p>
          <section v-for="month in months" :key="month.key" class="month">
            <div class="month-header" :class="{ 'month-reviewed': isFullyReviewed(month) }">
              <button
                class="month-toggle"
                data-testid="library-month"
                :data-month="month.key"
                :aria-expanded="openMonths.has(month.key)"
                @click="toggleMonth(month.key)"
              >
                <span class="month-title">{{ monthTitle(month) }}</span>
                <span v-if="month.marked && month.unreviewed > 0" class="month-new">{{ t.libraryNewStickers(month.unreviewed) }}</span>
                <span class="month-count">{{ month.entries.length }}</span>
                <ion-icon :icon="openMonths.has(month.key) ? chevronUp : chevronDown" aria-hidden="true" />
              </button>
              <button
                class="month-review"
                data-testid="library-month-review"
                :data-month="month.key"
                :aria-pressed="isFullyReviewed(month)"
                :aria-label="t.libraryMonthReviewed(monthTitle(month))"
                @click="toggleReviewed(month)"
              >
                <ion-icon :icon="isFullyReviewed(month) ? checkmarkCircle : checkmarkCircleOutline" aria-hidden="true" />
              </button>
            </div>
            <div v-if="openMonths.has(month.key)" class="slot-grid">
              <button
                v-for="entry in month.entries"
                :key="entry.sticker.uri"
                class="slot checker"
                :class="{ 'slot-reviewed': entry.reviewed }"
                data-testid="library-received-sticker"
                :data-reviewed="entry.reviewed"
                :data-used="entry.used"
                @click="pickReceived(entry.sticker)"
              >
                <img :src="Capacitor.convertFileSrc(entry.sticker.uri)" alt="" loading="lazy" />
                <ion-icon v-if="entry.used" class="slot-used" :icon="checkmark" :aria-label="t.libraryUsed" />
              </button>
            </div>
          </section>
        </template>
      </template>
    </template>
  </ion-content>
</template>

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
// null until the user first opens or closes a month: until then only the newest month is open.
let expandedMonths: ReadonlySet<string> | null = null;
</script>

<script setup lang="ts">
import { Capacitor } from '@capacitor/core';
import { Directory } from '@capacitor/filesystem';
import { IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonLabel, IonSegment, IonSegmentButton, IonSpinner, IonTitle, IonToolbar, modalController } from '@ionic/vue';
import { arrowBack, chevronDown, chevronUp } from 'ionicons/icons';
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { usePacks } from '../composables/stores';
import { t } from '../i18n';
import { bytesToBlob } from '../lib/bytes';
import { readBytes, removeFile } from '../lib/fs';
import { StickerBridge } from '../lib/native';
import { packFilePath } from '../lib/packs';
import type { PickedFile } from '../lib/pickers';
import { groupByMonth, type StickerMonth } from '../lib/stickerMonths';
import StickerImage from './StickerImage.vue';

const packs = usePacks();
const tab = ref<Tab>(lastTab);
// null until the access status has been read.
const access = ref<{ available: boolean; granted: boolean } | null>(null);
// null until the first list of this session has been read.
const received = shallowRef<LibrarySticker[] | null>(receivedCache);
const months = computed(() => (received.value ? groupByMonth(received.value) : []));
const expanded = shallowRef<ReadonlySet<string> | null>(expandedMonths);
const listFailed = ref(false);
const content = useTemplateRef<InstanceType<typeof IonContent>>('content');
// The directory is read at most once per opening; a failed read can be retried.
let listing = false;

const mine = computed(() => packs.value.flatMap((pack) => pack.stickers.map((sticker) => ({ pack, sticker }))));

onMounted(async () => {
  access.value = await StickerBridge.getStickerLibraryStatus();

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
    received.value = stickers;
    receivedCache = stickers;
  } catch {
    // A failed background refresh keeps the cached list on screen; the failure is shown only when there is no list to show.
    listing = false;
    listFailed.value = true;
  }
}

function isExpanded(key: string): boolean {
  return expanded.value ? expanded.value.has(key) : key === months.value[0]?.key;
}

function toggleMonth(key: string): void {
  const next = new Set(expanded.value ?? months.value.slice(0, 1).map((month) => month.key));
  if (!next.delete(key)) {
    next.add(key);
  }

  expanded.value = next;
  expandedMonths = next;
}

function monthTitle(month: StickerMonth): string {
  const format = new Intl.DateTimeFormat(document.documentElement.lang, { year: 'numeric', month: 'long' });

  return format.format(new Date(month.year, month.month - 1, 1));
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
          <section v-for="month in months" :key="month.key" class="month">
            <button
              class="month-header"
              data-testid="library-month"
              :data-month="month.key"
              :aria-expanded="isExpanded(month.key)"
              @click="toggleMonth(month.key)"
            >
              <span class="month-title">{{ monthTitle(month) }}</span>
              <span class="month-count">{{ month.stickers.length }}</span>
              <ion-icon :icon="isExpanded(month.key) ? chevronUp : chevronDown" aria-hidden="true" />
            </button>
            <div v-if="isExpanded(month.key)" class="slot-grid">
              <button v-for="sticker in month.stickers" :key="sticker.uri" class="slot checker" data-testid="library-received-sticker" @click="pickReceived(sticker)">
                <img :src="Capacitor.convertFileSrc(sticker.uri)" alt="" loading="lazy" />
              </button>
            </div>
          </section>
        </template>
      </template>
    </template>
  </ion-content>
</template>

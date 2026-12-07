import {
  signInAnonymously,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  doc,
  updateDoc,
  deleteDoc,
  getDocs,
  setDoc,
  writeBatch,
  arrayUnion,
  onSnapshot,
  query,
  where,
  runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

import { auth, db, COLLECTIONS } from "../config/firebaseConfig.js";
import {
  DEFAULT_USERS,
  PIEZAS_DANADAS_INICIALES,
  TIPOS_ATENCION_INICIALES
} from "../config/constants.js";

const COUNTERS_COLLECTION = "contadores_diarios";

export class FirestoreService {
  constructor() {
    this.auth = auth;
    this.db = db;
    this.recordsRef = collection(this.db, COLLECTIONS.EQUIPOS);
    this.usersRef = collection(this.db, COLLECTIONS.USUARIOS);
    this.unsubscribeDailyListener = null;
    this.seedingUsers = false;
  }

  initAuth(onReadyCallback, onErrorCallback) {
    onAuthStateChanged(this.auth, (user) => {
      if (user) {
        onReadyCallback(user);
      }
    });

    signInAnonymously(this.auth).catch((err) => {
      console.error("Error de autenticación Firebase:", err);
      onErrorCallback("No se pudo iniciar sesión en Firebase. Verifica Authentication > Anónimo.");
    });
  }

  subscribeUsers(onUsersUpdate) {
    return onSnapshot(this.usersRef, async (snapshot) => {
      if (snapshot.empty) {
        if (this.seedingUsers) return;
        this.seedingUsers = true;
        try {
          const batch = writeBatch(this.db);
          for (const u of DEFAULT_USERS) {
            const userDocRef = doc(this.db, COLLECTIONS.USUARIOS, u.usuario.toLowerCase());
            batch.set(userDocRef, { ...u, createdAt: Date.now() }, { merge: true });
          }
          await batch.commit();
        } finally {
          this.seedingUsers = false;
        }
        return;
      }

      const uniqueMap = new Map();
      snapshot.docs.forEach((d) => {
        const data = { id: d.id, ...d.data() };
        const key = (data.usuario || d.id).toLowerCase();
        if (!uniqueMap.has(key)) {
          uniqueMap.set(key, data);
        }
      });

      onUsersUpdate(Array.from(uniqueMap.values()));
    });
  }

  async createUser(userData) {
    const cleanUsername = userData.usuario.trim().toLowerCase();
    const userDocRef = doc(this.db, COLLECTIONS.USUARIOS, cleanUsername);
    return await setDoc(userDocRef, { ...userData, usuario: cleanUsername, createdAt: Date.now() });
  }

  async updateUser(userId, updatedFields) {
    const ref = doc(this.db, COLLECTIONS.USUARIOS, userId);
    return await updateDoc(ref, updatedFields);
  }

  async deleteUser(userId) {
    const ref = doc(this.db, COLLECTIONS.USUARIOS, userId);
    return await deleteDoc(ref);
  }

  subscribeRecordsByDate(dateStr, onDataCallback, onErrorCallback) {
    if (this.unsubscribeDailyListener) {
      this.unsubscribeDailyListener();
    }

    const q = query(this.recordsRef, where("fecha", "==", dateStr));
    this.unsubscribeDailyListener = onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        onDataCallback(list);
      },
      (err) => {
        console.error("Error Firestore onSnapshot:", err);
        onErrorCallback("Error de permisos en Firestore. Revisa las reglas de seguridad.");
      }
    );

    return this.unsubscribeDailyListener;
  }

  subscribeAllRecordsOnceOrLive(onDataCallback) {
    return onSnapshot(this.recordsRef, (snapshot) => {
      const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      onDataCallback(list);
    });
  }

  // TRANSACCIÓN ATÓMICA: Garantiza correlativos únicos (#1, #2, #3...)
  async createRecordWithAtomicNumber(recordData) {
    const counterDocRef = doc(this.db, COUNTERS_COLLECTION, recordData.fecha);
    const newRecordRef = doc(this.recordsRef);

    const assignedNumber = await runTransaction(this.db, async (transaction) => {
      const counterSnap = await transaction.get(counterDocRef);
      const currentCount = counterSnap.exists() ? Number(counterSnap.data().ultimoNumero) || 0 : 0;
      const nextNumber = currentCount + 1;

      transaction.set(
        counterDocRef,
        {
          fecha: recordData.fecha,
          ultimoNumero: nextNumber,
          updatedAt: Date.now()
        },
        { merge: true }
      );

      transaction.set(newRecordRef, {
        ...recordData,
        numeroDia: nextNumber
      });

      return nextNumber;
    });

    return { id: newRecordRef.id, numeroDia: assignedNumber };
  }

  async updateRecord(id, updatedFields) {
    const docRef = doc(this.db, COLLECTIONS.EQUIPOS, id);
    return await updateDoc(docRef, updatedFields);
  }

  // Elimina el registro y reinicia el contador SOLO si la fecha queda en 0 registros
  async deleteRecord(id, fecha) {
    const docRef = doc(this.db, COLLECTIONS.EQUIPOS, id);
    await deleteDoc(docRef);

    if (fecha) {
      const q = query(this.recordsRef, where("fecha", "==", fecha));
      const remainingSnap = await getDocs(q);

      if (remainingSnap.empty) {
        const counterDocRef = doc(this.db, COUNTERS_COLLECTION, fecha);
        await setDoc(
          counterDocRef,
          {
            fecha,
            ultimoNumero: 0,
            updatedAt: Date.now()
          },
          { merge: true }
        );
        return { counterReset: true };
      }
    }

    return { counterReset: false };
  }

  subscribeCustomParts(onPartsUpdate) {
    const docRef = doc(this.db, "configuracion_sistema", "piezas_taller");
    return onSnapshot(docRef, async (snap) => {
      if (!snap.exists()) {
        await setDoc(docRef, {
          lista: PIEZAS_DANADAS_INICIALES,
          updatedAt: Date.now()
        });
        onPartsUpdate([...PIEZAS_DANADAS_INICIALES]);
        return;
      }
      const lista = Array.isArray(snap.data().lista) ? snap.data().lista : PIEZAS_DANADAS_INICIALES;
      onPartsUpdate(lista);
    });
  }

  async addCustomPartTag(newPartName) {
    const docRef = doc(this.db, "configuracion_sistema", "piezas_taller");
    return await setDoc(
      docRef,
      {
        lista: arrayUnion(newPartName),
        updatedAt: Date.now()
      },
      { merge: true }
    );
  }

  subscribeAttentionTypes(onTypesUpdate) {
    const docRef = doc(this.db, "configuracion_sistema", "tipos_atencion");
    return onSnapshot(docRef, async (snap) => {
      if (!snap.exists()) {
        await setDoc(docRef, {
          lista: TIPOS_ATENCION_INICIALES,
          updatedAt: Date.now()
        });
        onTypesUpdate([...TIPOS_ATENCION_INICIALES]);
        return;
      }
      const lista = Array.isArray(snap.data().lista) ? snap.data().lista : TIPOS_ATENCION_INICIALES;
      onTypesUpdate(lista);
    });
  }

  async addAttentionTypeTag(newTypeName) {
    const docRef = doc(this.db, "configuracion_sistema", "tipos_atencion");
    return await setDoc(
      docRef,
      {
        lista: arrayUnion(newTypeName),
        updatedAt: Date.now()
      },
      { merge: true }
    );
  }
}
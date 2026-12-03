"""
backend/app/verifier/manifest.py

Unsigned W3C PROV-style JSON-LD verification manifest (spec 06 R4.2):
source file entity (SHA-256) -> parse and normalise activity -> table entity
(checksum, counts, column proofs, property-test count). Hash-based
verification only; the manifest is not signed.
"""
from __future__ import annotations

from typing import Any

NOTE = (
    "Unsigned verification manifest. It records hash-based verification of a resurrection: "
    "SHA-256 of the source file, the normalised table checksum and per-column checks. "
    "It is not signed; re-run the checks against the source file to confirm it."
)


def build_manifest(row: Any, source_bytes: int, proof: dict[str, Any]) -> dict[str, Any]:
    rid = str(row["id"])
    src_id = f"urn:sha256:{row['source_sha256']}"
    activity_id = f"urn:lazarus-db:resurrection:{rid}"
    agent_id = "urn:lazarus-db:agent:dbf-parser"
    table_id = f"urn:lazarus-db:table:resurrected.{row['target_table']}"
    cert = proof.get("certificate") or {}
    chain = proof.get("audit_chain") or {}
    graph: list[dict[str, Any]] = [
        {
            "@id": src_id,
            "@type": "prov:Entity",
            "prov:label": row["source_filename"],
            "lazarus:sha256": row["source_sha256"],
            "lazarus:byteLength": source_bytes,
            "lazarus:headerRecordCount": proof["header_record_count"],
        },
        {
            "@id": agent_id,
            "@type": "prov:SoftwareAgent",
            "prov:label": "Lazarus DB byte-offset-aware DBF parser and normaliser",
        },
        {
            "@id": activity_id,
            "@type": "prov:Activity",
            "prov:label": "parse and normalise",
            "prov:used": {"@id": src_id},
            "prov:wasAssociatedWith": {"@id": agent_id},
            "prov:endedAtTime": {"@value": row["created_at"].isoformat(), "@type": "xsd:dateTime"},
            "lazarus:encoding": row["encoding"],
            "lazarus:encodingSource": row["encoding_source"],
        },
        {
            "@id": table_id,
            "@type": "prov:Entity",
            "prov:label": f"resurrected.{row['target_table']}",
            "prov:wasGeneratedBy": {"@id": activity_id},
            "prov:wasDerivedFrom": {"@id": src_id},
            "lazarus:tableChecksum": proof["table_checksum"],
            "lazarus:sourceChecksum": proof["source_checksum"],
            "lazarus:loadedRecordCount": proof["table_record_count"],
            "lazarus:checks": proof["checks"],
            "lazarus:allColumnsMatch": proof["all_match"],
            "lazarus:columnProofs": [
                {
                    "lazarus:column": c["column"],
                    "lazarus:type": c["type"],
                    "lazarus:nonNull": c["table"]["non_null"],
                    "lazarus:null": c["table"]["null"],
                    "lazarus:distinct": c["table"]["distinct"],
                    "lazarus:sum": c["table"]["sum"],
                    "lazarus:sha256": c["table"]["sha256"],
                    "lazarus:matchesSource": c["all_match"],
                }
                for c in proof["columns"]
            ],
            "lazarus:propertyTestExampleCount": cert.get("property_test_example_count"),
        },
    ]
    if cert:
        graph.append({
            "@id": f"urn:uuid:{cert['certificate_id']}",
            "@type": "prov:Entity",
            "prov:label": "Resurrection Certificate (append-only, hash-chained audit log)",
            "prov:wasDerivedFrom": {"@id": table_id},
            "lazarus:seq": cert.get("seq"),
            "lazarus:roundTripVerified": cert.get("round_trip_verified"),
            "lazarus:prevHash": cert.get("prev_hash"),
            "lazarus:rowHash": cert.get("row_hash"),
            "lazarus:auditChainIntact": chain.get("chain_intact"),
        })
    return {
        "@context": {
            "prov": "http://www.w3.org/ns/prov#",
            "xsd": "http://www.w3.org/2001/XMLSchema#",
            "lazarus": "urn:lazarus-db:vocab:",
        },
        "@id": f"urn:lazarus-db:manifest:{rid}",
        "lazarus:signed": False,
        "lazarus:note": NOTE,
        "@graph": graph,
    }

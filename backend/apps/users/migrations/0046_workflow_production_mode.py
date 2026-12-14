from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("users", "0045_workflow_track_crates"),
    ]

    operations = [
        migrations.AddField(
            model_name="companyworkflowsettings",
            name="production_mode",
            field=models.CharField(
                choices=[
                    ("linked", "Powiązana z zamówieniami (MTO)"),
                    ("stock", "Na zapas / bez powiązań (MTS)"),
                ],
                default="linked",
                max_length=10,
                help_text=(
                    "'linked' — production orders can be linked to customer orders with per-order quantities. "
                    "'stock' — production always goes to warehouse stock with no customer order links. "
                    "Affects what the production form shows and how documents are connected."
                ),
            ),
        ),
    ]
